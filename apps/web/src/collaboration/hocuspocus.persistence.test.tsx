import { HocuspocusProvider } from '@hocuspocus/provider';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  createBoardDoc,
  createObject,
  getObjectsMap,
  listObjects,
  moveObjects,
  updateObject,
} from '@mirro/board-model';
import { buildApp } from '../../../api/src/server.js';
import { ensureDatabaseSchema, pool } from '../../../api/src/database/client.js';
import { BoardDocManager } from '../../../api/src/services/docManager.js';
import { createCollaborationServer } from '../../../api/src/collaboration/hocuspocus.js';

const runIntegration = process.env.RUN_INTEGRATION_TESTS === 'true';

function waitFor<T>(
  read: () => T | Promise<T>,
  isReady: (value: T) => boolean,
  description: string
): Promise<T> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 10000;
    const check = async () => {
      try {
        const value = await read();
        if (isReady(value)) {
          resolve(value);
          return;
        }
        if (Date.now() >= deadline) {
          reject(new Error(`Timed out waiting for ${description}`));
          return;
        }
        setTimeout(check, 20);
      } catch (error) {
        reject(error);
      }
    };
    void check();
  });
}

function connectProvider(boardId: string, token: string, url: string, doc: Y.Doc) {
  let resolveSynced!: () => void;
  let rejectSynced!: (error: Error) => void;
  const synced = new Promise<void>((resolve, reject) => {
    resolveSynced = resolve;
    rejectSynced = reject;
  });
  const provider = new HocuspocusProvider({
    url,
    name: boardId,
    token,
    document: doc,
    quiet: true,
    preserveConnection: false,
    onSynced: ({ state }) => {
      if (state) resolveSynced();
    },
    onAuthenticationFailed: ({ reason }) => rejectSynced(new Error(reason)),
  });
  return { provider, synced };
}

describe.skipIf(!runIntegration)('Hocuspocus persistence integration', () => {
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;

  afterAll(async () => {
    if (app) await app.close();
    await pool.end();
  });

  it('rejects a failed WebSocket update before authority changes, then recovers and syncs clients', async () => {
    await ensureDatabaseSchema();
    app ??= await buildApp();
    await app.ready();

    const sessionResponse = await app.inject({ method: 'POST', url: '/api/eval/session' });
    expect(sessionResponse.statusCode).toBe(201);
    const session = sessionResponse.json();
    const boardId = session.board_id as string;
    const manager = new BoardDocManager();
    const collaboration = createCollaborationServer(manager);
    const suffix = randomUUID().replace(/-/g, '');
    const sequenceName = `mirro_ws_attempt_${suffix}`;
    const functionName = `mirro_ws_fail_${suffix}`;
    const triggerName = `${functionName}_trigger`;
    let providerA: HocuspocusProvider | undefined;
    let providerB: HocuspocusProvider | undefined;
    let docA: Y.Doc | undefined;
    let docB: Y.Doc | undefined;

    try {
      await pool.query(`CREATE SEQUENCE ${sequenceName}`);
      await pool.query(`
        CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.board_id = '${boardId.replace(/'/g, "''")}' THEN
            PERFORM nextval('${sequenceName}');
            RAISE EXCEPTION 'injected WebSocket persistence failure';
          END IF;
          RETURN NEW;
        END;
        $$;
        CREATE TRIGGER ${triggerName}
        BEFORE INSERT ON board_updates
        FOR EACH ROW EXECUTE FUNCTION ${functionName}();
      `);
      await collaboration.listen(0);
      const wsUrl = `ws://127.0.0.1:${collaboration.address.port}`;
      const clientDocA = createBoardDoc();
      const clientDocB = createBoardDoc();
      docA = clientDocA;
      docB = clientDocB;
      const clientA = connectProvider(boardId, session.owner_token, wsUrl, clientDocA);
      const clientB = connectProvider(boardId, session.editor_token, wsUrl, clientDocB);
      providerA = clientA.provider;
      providerB = clientB.provider;
      await Promise.all([clientA.synced, clientB.synced]);

      const text = `WebSocket recovery ${suffix}`;
      createObject(
        clientDocA,
        { type: 'sticky', x: 25, y: 50, w: 200, h: 150, text },
        'websocket-client'
      );

      await waitFor(
        async () => {
          const result = await pool.query(
            `SELECT is_called FROM ${sequenceName}`
          );
          return result.rows[0]?.is_called === true;
        },
        Boolean,
        'the injected database failure'
      );
      expect(await manager.read(boardId, listObjects)).not.toContainEqual(
        expect.objectContaining({ text })
      );
      const uncommittedRows = await pool.query(
        'SELECT id FROM board_updates WHERE board_id = $1',
        [boardId]
      );
      expect(uncommittedRows.rows).toHaveLength(0);

      await pool.query(`DROP TRIGGER ${triggerName} ON board_updates`);
      await pool.query(`DROP FUNCTION ${functionName}()`);
      providerA.forceSync();

      await waitFor(
        () => manager.read(boardId, listObjects),
        (objects) => objects.some((object) => object.text === text),
        'the recovered authoritative update'
      );
      await waitFor(
        () => listObjects(clientDocB),
        (objects) => objects.some((object) => object.text === text),
        'synchronization to the second WebSocket client'
      );

      const persistedRows = await pool.query(
        'SELECT operation_id FROM board_updates WHERE board_id = $1',
        [boardId]
      );
      expect(persistedRows.rows).toHaveLength(1);
      expect(new Set(persistedRows.rows.map((row: { operation_id: string }) => row.operation_id)).size).toBe(1);
    } finally {
      await pool.query(`DROP TRIGGER IF EXISTS ${triggerName} ON board_updates`);
      await pool.query(`DROP FUNCTION IF EXISTS ${functionName}()`);
      providerA?.destroy();
      providerB?.destroy();
      await collaboration.destroy();
      docA?.destroy();
      docB?.destroy();
      await manager.evict(boardId);
      await pool.query(`DROP SEQUENCE IF EXISTS ${sequenceName}`);
    }
  }, 30000);

  it('converges ten authenticated editor clients under concurrent Yjs edits', async () => {
    const testStartedAt = performance.now();
    const clientCount = 10;
    await ensureDatabaseSchema();
    app ??= await buildApp();
    await app.ready();

    const sessionResponse = await app.inject({ method: 'POST', url: '/api/eval/session' });
    expect(sessionResponse.statusCode).toBe(201);
    const session = sessionResponse.json();
    const boardId = session.board_id as string;
    const manager = new BoardDocManager();
    const collaboration = createCollaborationServer(manager);
    const clients: Array<{
      provider: HocuspocusProvider;
      doc: Y.Doc;
      synced: Promise<void>;
    }> = [];
    const suffix = randomUUID().replace(/-/g, '');
    let connectionSuccessCount = 0;
    let updateConvergenceMs = 0;
    let persistedOperationCount = 0;
    let disconnectSuccessCount = 0;

    try {
      const editorTokens = await Promise.all(
        Array.from({ length: clientCount }, async (_, index) => {
          const response = await app!.inject({
            method: 'POST',
            url: `/api/boards/${boardId}/share-links`,
            headers: { authorization: `Bearer ${session.owner_token}` },
            payload: { role: 'EDITOR', label: `six-client-editor-${index}-${suffix}` },
          });
          expect(response.statusCode).toBe(201);
          return response.json().token as string;
        })
      );

      await collaboration.listen(0);
      const wsUrl = `ws://127.0.0.1:${collaboration.address.port}`;
      const connectionStartedAt = performance.now();
      for (const token of editorTokens) {
        const doc = createBoardDoc();
        const client = connectProvider(boardId, token, wsUrl, doc);
        clients.push({ ...client, doc });
      }
      await Promise.all(clients.map((client) => client.synced));
      connectionSuccessCount = clients.filter(
        (client) => client.provider.configuration.websocketProvider.status === 'connected'
      ).length;
      expect(connectionSuccessCount).toBe(clientCount);
      expect(new Set(clients.map((client) => client.doc.clientID)).size).toBe(clientCount);
      const connectionTimeMs = performance.now() - connectionStartedAt;

      const updatesStartedAt = performance.now();
      const created = await Promise.all(
        clients.map((client, index) =>
          Promise.resolve(
            createObject(
              client.doc,
              {
                type: 'sticky',
                x: index * 240,
                y: 0,
                w: 200,
                h: 150,
                text: `six-client-${suffix}-${index}`,
              },
              `editor-${index}`
            )
          )
        )
      );
      const objectIds = created.map((object) => object.id);
      const docsConverged = () => {
        const updates = clients.map((client) =>
          Buffer.from(Y.encodeStateAsUpdate(client.doc)).toString('base64')
        );
        return updates.every((update) => update === updates[0]);
      };
      const allHaveTenUniqueObjects = () =>
        clients.every((client) => {
          const objects = listObjects(client.doc);
          return objects.length === clientCount && new Set(objects.map((object) => object.id)).size === clientCount;
        });

      await waitFor(
        () => clients,
        () => allHaveTenUniqueObjects() && docsConverged(),
        'all ten concurrent object creations to converge'
      );

      await Promise.all(
        clients.map((client, index) =>
          Promise.resolve(
            updateObject(client.doc, objectIds[index], {
              text: `edited-by-client-${index}-${suffix}`,
            })
          )
        )
      );
      await waitFor(
        () => clients,
        () =>
          docsConverged() &&
          clients.every((client) =>
            listObjects(client.doc).every((object) =>
              object.text.startsWith('edited-by-client-')
            )
          ),
        'different clients to edit separate objects'
      );

      const sharedId = objectIds[0];
      await Promise.all(
        clients.map((client, index) =>
          Promise.resolve().then(() => {
            const text = getObjectsMap(client.doc).get(sharedId)?.get('text');
            if (!(text instanceof Y.Text)) throw new Error('Shared sticky text is not collaborative Y.Text');
            client.doc.transact(() => text.insert(text.length, ` [shared-edit-${index}]`), `text-${index}`);
          })
        )
      );
      await waitFor(
        () => clients,
        () =>
          docsConverged() &&
          clients.every((client) => {
            const text = listObjects(client.doc).find((object) => object.id === sharedId)?.text ?? '';
            return clients.every((_, index) => text.includes(`[shared-edit-${index}]`));
          }),
        'all ten concurrent collaborative text inserts'
      );

      await Promise.all(
        clients.map((client, index) =>
          Promise.resolve(
            moveObjects(
              client.doc,
              [{ id: objectIds[index], x: 1200 + index * 175, y: 700 + index * 90 }],
              `move-${index}`
            )
          )
        )
      );
      await waitFor(
        () => clients,
        () =>
          docsConverged() &&
          clients.every((client) =>
            objectIds.every((id, index) => {
              const object = listObjects(client.doc).find((item) => item.id === id);
              return object?.x === 1200 + index * 175 && object.y === 700 + index * 90;
            })
          ),
        'ten clients to concurrently move different objects'
      );

      const competingPositions = clients.map((_, index) => ({
        x: 3000 + index * 125,
        y: 1800 + index * 85,
      }));
      await Promise.all(
        clients.map((client, index) =>
          Promise.resolve(
            moveObjects(
              client.doc,
              [{ id: objectIds[0], ...competingPositions[index] }],
              `competing-move-${index}`
            )
          )
        )
      );
      await waitFor(
        () => clients,
        () =>
          docsConverged() &&
          clients.every((client) => {
            const object = listObjects(client.doc).find((item) => item.id === objectIds[0]);
            return competingPositions.some(
              (position) => object?.x === position.x && object.y === position.y
            );
          }),
        'concurrent moves of the same object to resolve consistently'
      );
      updateConvergenceMs = performance.now() - updatesStartedAt;

      const authoritative = await manager.read(boardId, listObjects);
      expect(authoritative).toHaveLength(clientCount);
      expect(new Set(authoritative.map((object) => object.id)).size).toBe(clientCount);
      expect(docsConverged()).toBe(true);
      const winningPosition = authoritative.find((object) => object.id === objectIds[0]);
      expect(
        competingPositions.some(
          (position) => winningPosition?.x === position.x && winningPosition.y === position.y
        )
      ).toBe(true);

      const persisted = await pool.query(
        'SELECT operation_id FROM board_updates WHERE board_id = $1',
        [boardId]
      );
      const operationIds = persisted.rows.map((row: { operation_id: string }) => row.operation_id);
      expect(operationIds.length).toBeGreaterThan(0);
      expect(new Set(operationIds).size).toBe(operationIds.length);
      persistedOperationCount = operationIds.length;

      await manager.evict(boardId);
      const recoveredState = await manager.read(boardId, (doc) => ({
        objects: listObjects(doc),
        update: Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64'),
      }));
      expect(recoveredState.objects).toHaveLength(clientCount);
      expect(new Set(recoveredState.objects.map((object) => object.id)).size).toBe(clientCount);
      expect(recoveredState.update).toBe(
        Buffer.from(Y.encodeStateAsUpdate(clients[0].doc)).toString('base64')
      );
      expect(
        recoveredState.objects.find((object) => object.id === objectIds[0])?.text
      ).toContain('[shared-edit-');

      expect(
        clients.filter((client) => client.provider.configuration.websocketProvider.status === 'connected')
      ).toHaveLength(clientCount);
      console.info(
        `[m3-10] connectionSuccessRate=${((connectionSuccessCount / clientCount) * 100).toFixed(0)}% ` +
          `connections=${connectionSuccessCount}/${clientCount} ` +
          `connectMs=${connectionTimeMs.toFixed(1)} ` +
          `updateConvergenceMs=${updateConvergenceMs.toFixed(1)} ` +
          `persistedOperations=${persistedOperationCount}`
      );
    } finally {
      for (const client of clients) {
        client.provider.destroy();
      }
      let disconnectError: unknown;
      if (clients.length > 0) {
        try {
          await waitFor(
            () =>
              clients.map(
                (client) => client.provider.configuration.websocketProvider.status
              ),
            (statuses) => statuses.every((status) => status === 'disconnected'),
            'all editor WebSocket clients to disconnect cleanly'
          );
        } catch (error) {
          disconnectError = error;
        }
        disconnectSuccessCount = clients.filter(
          (client) => client.provider.configuration.websocketProvider.status === 'disconnected'
        ).length;
      }
      for (const client of clients) {
        client.doc.destroy();
      }
      await collaboration.destroy();
      await manager.evict(boardId);
      console.info(
        `[m3-10] disconnects=${disconnectSuccessCount}/${clientCount} ` +
          `totalDurationMs=${(performance.now() - testStartedAt).toFixed(1)}`
      );
      if (disconnectError) throw disconnectError;
    }
  }, 60000);

  it('authenticates board scope and accepts WebSocket object writes only from owners and editors', async () => {
    await ensureDatabaseSchema();
    app ??= await buildApp();
    await app.ready();

    const sessionResponse = await app.inject({ method: 'POST', url: '/api/eval/session' });
    const session = sessionResponse.json();
    const otherSessionResponse = await app.inject({ method: 'POST', url: '/api/eval/session' });
    const otherSession = otherSessionResponse.json();
    const boardId = session.board_id as string;
    const manager = new BoardDocManager();
    const collaboration = createCollaborationServer(manager);
    const clients: Array<{ provider: HocuspocusProvider; doc: Y.Doc }> = [];

    try {
      await collaboration.listen(0);
      const wsUrl = `ws://127.0.0.1:${collaboration.address.port}`;
      const connect = (token: string) => {
        const doc = createBoardDoc();
        const client = connectProvider(boardId, token, wsUrl, doc);
        clients.push({ provider: client.provider, doc });
        return { ...client, doc };
      };
      const owner = connect(session.owner_token);
      const editor = connect(session.editor_token);
      const commenter = connect(session.commenter_token);
      const viewer = connect(session.viewer_token);
      await Promise.all([owner.synced, editor.synced, commenter.synced, viewer.synced]);

      const rejectedTexts = [`commenter-${randomUUID()}`, `viewer-${randomUUID()}`];
      createObject(commenter.doc, {
        type: 'sticky',
        x: 0,
        y: 0,
        w: 100,
        h: 100,
        text: rejectedTexts[0],
      });
      createObject(viewer.doc, {
        type: 'rect',
        x: 200,
        y: 0,
        w: 100,
        h: 100,
        text: rejectedTexts[1],
      });
      await new Promise((resolve) => setTimeout(resolve, 350));
      const afterRejectedWrites = await manager.read(boardId, listObjects);
      for (const text of rejectedTexts) {
        expect(afterRejectedWrites.some((object) => object.text === text)).toBe(false);
      }

      const ownerText = `owner-${randomUUID()}`;
      createObject(owner.doc, {
        type: 'sticky',
        x: 0,
        y: 150,
        w: 100,
        h: 100,
        text: ownerText,
      });
      await waitFor(
        () => manager.read(boardId, listObjects),
        (objects) => objects.some((object) => object.text === ownerText),
        'owner WebSocket write'
      );

      const editorText = `editor-${randomUUID()}`;
      createObject(editor.doc, {
        type: 'ellipse',
        x: 200,
        y: 150,
        w: 100,
        h: 100,
        text: editorText,
      });
      await waitFor(
        () => manager.read(boardId, listObjects),
        (objects) => objects.some((object) => object.text === editorText),
        'editor WebSocket write'
      );

      const foreignDoc = createBoardDoc();
      const foreignClient = connectProvider(
        boardId,
        otherSession.owner_token,
        wsUrl,
        foreignDoc
      );
      clients.push({ provider: foreignClient.provider, doc: foreignDoc });
      await expect(foreignClient.synced).rejects.toThrow(/permission-denied|forbidden/i);
    } finally {
      for (const client of clients) {
        client.provider.destroy();
        client.doc.destroy();
      }
      await collaboration.destroy();
      await manager.evict(boardId);
    }
  }, 30000);
});
