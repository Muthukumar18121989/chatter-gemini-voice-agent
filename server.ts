import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { createLiveSession, evaluateBenchmarkQuestion, runTextAgentTurn } from './server/gemini.ts';
import { store, validateExternalUrl } from './server/store.ts';
import type { AgentVoice, ReplyLanguage, SpeechLanguageCode, Warehouse } from './src/types.ts';

const PORT = Number(process.env.PORT) || 3000;

const VALID_VOICES: AgentVoice[] = ['Zephyr', 'Kore', 'Puck', 'Charon', 'Fenrir'];
const VALID_SPEECH_LANGS: SpeechLanguageCode[] = ['en-IN', 'ta-IN', 'hi-IN'];
const VALID_REPLY_LANGS: ReplyLanguage[] = ['Auto', 'Tanglish', 'Hinglish', 'Tamil', 'Hindi', 'English'];
const VALID_HUBS: Warehouse[] = ['Chennai', 'Delhi', 'Pune'];
const VALID_WAREHOUSES: Array<Warehouse | 'All'> = ['All', 'Chennai', 'Delhi', 'Pune'];

function parseValidHub(value: unknown): Warehouse | null {
  return typeof value === 'string' && VALID_HUBS.includes(value as Warehouse)
    ? (value as Warehouse)
    : null;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  // Health
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, hasApiKey: Boolean(process.env.GEMINI_API_KEY) });
  });

  // Seeded data inspection
  app.get('/api/data/summary', (_req, res) => {
    res.json({
      forecasts: store.getForecasts(),
      sops: store.getSops(),
      tickets: store.getTicketsList(),
    });
  });

  // Settings
  app.get('/api/settings', (_req, res) => {
    res.json(store.getSettings());
  });

  app.post('/api/settings', (req, res) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;

    let erpBaseUrl: string | undefined;
    if (typeof body.erpBaseUrl === 'string') {
      const check = validateExternalUrl(body.erpBaseUrl);
      if (!check.ok) {
        res.status(400).json({ error: `ERP_BASE_URL: ${check.error}` });
        return;
      }
      erpBaseUrl = check.normalized;
    }

    let itsmBaseUrl: string | undefined;
    if (typeof body.itsmBaseUrl === 'string') {
      const check = validateExternalUrl(body.itsmBaseUrl);
      if (!check.ok) {
        res.status(400).json({ error: `ITSM_BASE_URL: ${check.error}` });
        return;
      }
      itsmBaseUrl = check.normalized;
    }

    const voiceName =
      typeof body.voiceName === 'string' && VALID_VOICES.includes(body.voiceName as AgentVoice)
        ? (body.voiceName as AgentVoice)
        : undefined;

    const speechLanguageCode =
      typeof body.speechLanguageCode === 'string' &&
      VALID_SPEECH_LANGS.includes(body.speechLanguageCode as SpeechLanguageCode)
        ? (body.speechLanguageCode as SpeechLanguageCode)
        : undefined;

    const replyLanguage =
      typeof body.replyLanguage === 'string' &&
      VALID_REPLY_LANGS.includes(body.replyLanguage as ReplyLanguage)
        ? (body.replyLanguage as ReplyLanguage)
        : undefined;

    const defaultWarehouse =
      typeof body.defaultWarehouse === 'string' &&
      VALID_WAREHOUSES.includes(body.defaultWarehouse as Warehouse | 'All')
        ? (body.defaultWarehouse as Warehouse | 'All')
        : undefined;

    const updated = store.updateSettings({
      erpBaseUrl,
      itsmBaseUrl,
      voiceName,
      speechLanguageCode,
      replyLanguage,
      defaultWarehouse,
    });
    res.json(updated);
  });

  app.post('/api/settings/reset', (_req, res) => {
    store.resetAll();
    res.json({ ok: true });
  });

  // Audit Log
  app.get('/api/audit', (_req, res) => {
    res.json({ entries: store.getAuditLog() });
  });

  app.delete('/api/audit', (_req, res) => {
    store.clearAuditLog();
    res.json({ ok: true });
  });

  // Action Confirmation (HTTP fallback / text mode)
  app.post('/api/actions/confirm', async (req, res) => {
    try {
      const { actionId, decision } = (req.body || {}) as {
        actionId?: string;
        decision?: 'confirm' | 'cancel';
      };
      if (!actionId || typeof actionId !== 'string') {
        res.status(400).json({ error: 'actionId is required' });
        return;
      }
      const resolved = await store.resolvePendingAction(
        actionId,
        decision === 'cancel' ? 'cancel' : 'confirm'
      );
      if (!resolved) {
        res.status(404).json({ error: 'Pending action not found' });
        return;
      }
      res.json({ action: resolved });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Action resolution failed';
      res.status(500).json({ error: message });
    }
  });

  // Text Mode Agent Turn (Talk text fallback + verification)
  app.post('/api/chat/text', async (req, res) => {
    try {
      const { prompt, pendingSku, pendingQuery, activeHub, fromChip } = (req.body || {}) as {
        prompt?: string;
        pendingSku?: string;
        pendingQuery?: string;
        activeHub?: string | null;
        fromChip?: boolean;
      };
      if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
        res.status(400).json({ error: 'prompt is required' });
        return;
      }
      const settings = store.getSettings();
      const result = await runTextAgentTurn(prompt, {
        allowActions: true,
        replyLanguage: settings.replyLanguage,
        activeHub: parseValidHub(activeHub),
        pendingSku: typeof pendingSku === 'string' ? pendingSku : undefined,
        pendingQuery: typeof pendingQuery === 'string' ? pendingQuery : undefined,
        fromChip: Boolean(fromChip),
      });
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Gemini request failed';
      res.status(500).json({ error: message });
    }
  });

  // Benchmark
  app.get('/api/benchmark/questions', (_req, res) => {
    res.json({ questions: store.getBenchmarkQuestions() });
  });

  app.post('/api/benchmark/run-one', async (req, res) => {
    try {
      const { id } = (req.body || {}) as { id?: string };
      const question = store.getBenchmarkQuestions().find((q) => q.id === id);
      if (!question) {
        res.status(404).json({ error: `Benchmark question ${id} not found` });
        return;
      }
      const result = await evaluateBenchmarkQuestion(question);
      res.json({ result });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Benchmark evaluation failed';
      res.status(500).json({ error: message });
    }
  });

  const server = http.createServer(app);

  // WebSocket bridge for Gemini Live API (/api/live)
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const urlPath = (request.url || '').split('?')[0];
    if (urlPath === '/api/live') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  wss.on('connection', async (clientWs: WebSocket, request) => {
    let liveSession: Awaited<ReturnType<typeof createLiveSession>> | null = null;
    let isClosing = false;

    const reqUrl = new URL(request.url || '/api/live', 'http://localhost');
    const initialActiveHub = parseValidHub(reqUrl.searchParams.get('activeHub'));

    const safeSend = (payload: unknown) => {
      try {
        if (clientWs.readyState === clientWs.OPEN) {
          clientWs.send(JSON.stringify(payload));
        }
      } catch {
        // Ignore socket write race on close
      }
    };

    try {
      const settings = store.getSettings();
      const session = await createLiveSession(
        settings.voiceName,
        settings.speechLanguageCode,
        settings.replyLanguage,
        initialActiveHub,
        {
          onAudio: (data) => safeSend({ type: 'audio', data }),
          onInputTranscript: (text, normalizedLabel, detectedHub) =>
            safeSend({ type: 'input_transcript', text, normalizedLabel, detectedHub }),
          onOutputTranscript: (text) => safeSend({ type: 'output_transcript', text }),
          onSources: (sources) => safeSend({ type: 'sources', sources }),
          onHubDetected: (hub) => safeSend({ type: 'hub_detected', hub }),
          onHubUsed: (hub) => safeSend({ type: 'hub_used', hub }),
          onHubClarification: (sku, query) =>
            safeSend({
              type: 'hub_clarification',
              sku,
              query,
              hubChoices: ['Chennai', 'Delhi', 'Pune'],
            }),
          onPendingAction: (action) => safeSend({ type: 'pending_action', action }),
          onActionResolved: (action) => safeSend({ type: 'action_resolved', action }),
          onInterrupted: () => safeSend({ type: 'interrupted' }),
          onTurnComplete: () => safeSend({ type: 'turn_complete' }),
          onError: (message) => safeSend({ type: 'error', message }),
          onClose: () => {
            if (!isClosing) {
              safeSend({ type: 'session_closed' });
            }
          },
        }
      );

      if (isClosing || clientWs.readyState !== clientWs.OPEN) {
        session.close();
        return;
      }

      liveSession = session;
      safeSend({ type: 'ready' });
    } catch (err) {
      safeSend({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to start Gemini Live session',
      });
      try {
        clientWs.close();
      } catch {
        // Ignore
      }
      return;
    }

    clientWs.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          audio?: string;
          text?: string;
          pendingSku?: string;
          pendingQuery?: string;
          activeHub?: string | null;
          replyLanguage?: string;
          actionId?: string;
          decision?: 'confirm' | 'cancel';
        };

        if (msg.type === 'turn_start' && liveSession) {
          const explicitHub =
            msg.activeHub !== undefined ? parseValidHub(msg.activeHub) : undefined;
          const explicitLang =
            typeof msg.replyLanguage === 'string' &&
            VALID_REPLY_LANGS.includes(msg.replyLanguage as ReplyLanguage)
              ? (msg.replyLanguage as ReplyLanguage)
              : undefined;
          if (explicitLang) {
            store.updateSettings({ replyLanguage: explicitLang });
          }
          liveSession.prepareAudioTurn(explicitHub, explicitLang);
        } else if (msg.type === 'audio' && typeof msg.audio === 'string' && liveSession) {
          liveSession.sendAudio(msg.audio);
        } else if (msg.type === 'audio_end' && liveSession) {
          liveSession.endAudioStream();
        } else if (msg.type === 'set_active_hub') {
          liveSession?.setActiveHub(parseValidHub(msg.activeHub));
        } else if (msg.type === 'text' && typeof msg.text === 'string' && liveSession) {
          const pendingSku = typeof msg.pendingSku === 'string' ? msg.pendingSku : undefined;
          const pendingQuery = typeof msg.pendingQuery === 'string' ? msg.pendingQuery : undefined;
          const explicitActiveHub =
            msg.activeHub !== undefined ? parseValidHub(msg.activeHub) : undefined;
          liveSession.sendText(msg.text, pendingSku, pendingQuery, explicitActiveHub);
        } else if (msg.type === 'set_reply_language' && typeof msg.replyLanguage === 'string') {
          if (VALID_REPLY_LANGS.includes(msg.replyLanguage as ReplyLanguage)) {
            const lang = msg.replyLanguage as ReplyLanguage;
            store.updateSettings({ replyLanguage: lang });
            liveSession?.setReplyLanguage(lang);
          }
        } else if (msg.type === 'confirm_action' && typeof msg.actionId === 'string') {
          const resolved = await store.resolvePendingAction(
            msg.actionId,
            msg.decision === 'cancel' ? 'cancel' : 'confirm'
          );
          if (resolved) {
            safeSend({ type: 'action_resolved', action: resolved });
            liveSession?.notifyActionResolved(resolved);
          }
        }
      } catch (err) {
        safeSend({
          type: 'error',
          message: err instanceof Error ? err.message : 'Invalid WebSocket message',
        });
      }
    });

    clientWs.on('close', () => {
      isClosing = true;
      liveSession?.close();
      liveSession = null;
    });

    clientWs.on('error', () => {
      isClosing = true;
      liveSession?.close();
      liveSession = null;
    });
  });

  // Vite dev middleware vs static production build
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Chatter server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server error:', err);
  process.exit(1);
});
