import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const allowedOrigins = new Set([
  "https://agoocharlie11-luffy.github.io",
  "https://agoocharlie11.github.io",
]);

function corsHeaders(origin: string | null) {
  return {
    "Access-Control-Allow-Origin": origin && allowedOrigins.has(origin)
      ? origin
      : "https://agoocharlie11-luffy.github.io",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function json(body: unknown, status = 200, origin: string | null = null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(origin), "Content-Type": "application/json" },
  });
}

type Agent = { id: string; name: string; role: string; persona: string; mode: string; sort: number };
type OfficeRequestBody = {
  action?: string;
  message?: string;
  language?: string;
  voice?: boolean;
  target?: string;
  conversationId?: string;
};
type ChatMessage = { role: "user" | "assistant"; agentId: string; name: string; content: string; delegatedTo?: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SPOKEN = 700;

// --- n8n bridge -------------------------------------------------------------
// charlie-chat : { message } -> { reply }          (Gemini chain)
// charlie-tts  : { message } -> { audioBase64 }    (ElevenLabs)
async function callN8n(
  base: string,
  path: string,
  secret: string,
  payload: Record<string, unknown>,
  timeoutMs = 60000,
): Promise<Record<string, unknown>> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}/webhook/${path}`, {
      method: "POST",
      signal: ctrl.signal,
      headers: {
        "Content-Type": "application/json",
        "x-office-secret": secret,
        "Accept": "application/json",
        "ngrok-skip-browser-warning": "1",
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`n8n ${path} returned HTTP ${res.status}`);
    const data = await res.json().catch(() => ({}));
    return (data && typeof data === "object") ? data as Record<string, unknown> : {};
  } finally {
    clearTimeout(timer);
  }
}

async function askLLM(base: string, secret: string, prompt: string): Promise<string> {
  const d = await callN8n(base, "charlie-chat", secret, { message: prompt });
  const text = [d.reply, d.output, d.text, d.response].find((v) => typeof v === "string" && v.trim());
  if (!text) throw new Error("The AI workflow returned an empty reply");
  return String(text).trim();
}

function parseRoute(raw: string): { delegate: string | null; say: string } {
  const m = raw.replace(/```json|```/gi, "").match(/\{[\s\S]*\}/);
  if (m) {
    try {
      const o = JSON.parse(m[0]);
      if (o && typeof o.say === "string" && o.say.trim()) {
        return { delegate: typeof o.delegate === "string" ? o.delegate : null, say: o.say.trim() };
      }
    } catch { /* fall through */ }
  }
  return { delegate: null, say: raw };
}

function transcript(history: { role: string; agent_id: string | null; content: string }[], agents: Agent[]) {
  if (!history.length) return "(no earlier messages)";
  return history.map((h) => {
    const who = h.role === "user" ? "User" : (agents.find((a) => a.id === h.agent_id)?.name ?? "Charlie");
    return `${who}: ${h.content.slice(0, 300)}`;
  }).join("\n");
}

function charliePrompt(team: Agent[], history: string, message: string, language: string) {
  const roster = team.map((a) => `- ${a.id}: ${a.name} - ${a.persona}`).join("\n");
  return [
    "You are Charlie, the main AI agent of a private personal AI office. You talk with the owner by voice, so keep answers short and natural.",
    "Your team of specialist agents:",
    roster,
    "",
    "Decide whether the request clearly belongs to one team member.",
    'Reply with ONLY a JSON object, no markdown: {"delegate": "<agent id or null>", "say": "<what you say to the user>"}',
    '- If you delegate, "say" is ONE short sentence handing the request to that agent.',
    '- If you do not delegate, "say" is your complete answer (max 3 sentences).',
    `Reply in the language the user writes in (language hint: ${language}). Never claim to have run a workflow or accessed accounts; you cannot from here.`,
    "",
    "Conversation so far:",
    history,
    "",
    `User: ${message}`,
  ].join("\n");
}

function agentPrompt(agent: Agent, history: string, message: string, language: string, handoff?: string) {
  return [
    `You are ${agent.name}, a specialist AI agent in Charlie's private AI office. Your role: ${agent.persona}`,
    handoff ? `Charlie handed you this request and said: "${handoff}"` : "The owner is talking to you directly.",
    "Answer in at most 4 short sentences, in the language the user writes in" + ` (language hint: ${language}).`,
    "You are in advisor mode: from here you cannot run workflows, open Xero or read email. Never claim you did. If real data is needed, say what you would check and that the workflow must be run or connected.",
    "",
    "Conversation so far:",
    history,
    "",
    `User request: ${message}`,
  ].join("\n");
}

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(origin) });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, origin);

  const authHeader = req.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) return json({ error: "Unauthorized" }, 401, origin);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
  let serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  try {
    const secretKeys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}") as Record<string, unknown>;
    if (typeof secretKeys.default === "string" && secretKeys.default) serviceKey = secretKeys.default;
  } catch { /* preserve the legacy fallback if the key map is unavailable */ }
  const allowedUserId = Deno.env.get("OFFICE_ALLOWED_USER_ID");
  const n8nBaseUrl = Deno.env.get("N8N_BASE_URL")?.replace(/\/$/, "");
  const webhookSecret = Deno.env.get("N8N_WEBHOOK_SECRET");
  const ttsSecret = Deno.env.get("N8N_TTS_WEBHOOK_SECRET") ?? webhookSecret;

  if (!supabaseUrl || !supabaseAnonKey || !serviceKey || !allowedUserId || !n8nBaseUrl || !webhookSecret) {
    return json({ error: "Server configuration incomplete" }, 503, origin);
  }

  // 1) Verify the caller
  const authClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userError } = await authClient.auth.getUser(authHeader.slice(7));
  if (userError || !userData.user || userData.user.id !== allowedUserId) {
    return json({ error: "Forbidden" }, 403, origin);
  }
  const userId = userData.user.id;

  // 2) Service client: tables have RLS with no policies, so only this function touches them
  const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  let body: OfficeRequestBody;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400, origin);
  }

  const { data: agentRows } = await db.from("office_agents").select("*").order("sort");
  const agents = (agentRows ?? []) as Agent[];

  // --- overview ---------------------------------------------------------------
  if (body.action === "overview") {
    let backendConnected = false;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 6000);
      const r = await fetch(`${n8nBaseUrl}/healthz`, {
        signal: ctrl.signal,
        headers: { "ngrok-skip-browser-warning": "1" },
      });
      clearTimeout(t);
      backendConnected = r.ok;
    } catch { backendConnected = false; }

    const { data: acts } = await db.from("office_messages")
      .select("agent_id, delegated_to, content, created_at")
      .eq("user_id", userId)
      .not("delegated_to", "is", null)
      .order("created_at", { ascending: false })
      .limit(8);

    return json({
      backendConfigured: true,
      backendConnected,
      backendStatus: backendConnected ? "connected" : "n8n_unreachable",
      agents: agents.map(({ id, name, role, mode }) => ({ id, name, role, mode })),
      activity: acts ?? [],
      checkedAt: new Date().toISOString(),
    }, 200, origin);
  }

  // --- history ----------------------------------------------------------------
  if (body.action === "history") {
    if (!body.conversationId || !UUID.test(body.conversationId)) return json({ messages: [] }, 200, origin);
    const { data } = await db.from("office_messages")
      .select("role, agent_id, content, delegated_to, created_at")
      .eq("user_id", userId)
      .eq("conversation_id", body.conversationId)
      .order("created_at", { ascending: true })
      .limit(40);
    const messages: ChatMessage[] = (data ?? []).map((m) => ({
      role: m.role === "user" ? "user" : "assistant",
      agentId: m.agent_id ?? "charlie",
      name: m.role === "user" ? "You" : (agents.find((a) => a.id === m.agent_id)?.name ?? "Charlie"),
      content: m.content,
      delegatedTo: m.delegated_to ?? undefined,
    }));
    return json({ messages }, 200, origin);
  }

  // --- chat -------------------------------------------------------------------
  if (body.action === "chat") {
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message) return json({ error: "Message is required" }, 400, origin);
    if (message.length > 2000) return json({ error: "Message exceeds 2,000 characters" }, 400, origin);

    const language = typeof body.language === "string" && body.language.trim() ? body.language.trim().slice(0, 12) : "en-US";
    const voice = body.voice !== false;
    const conversationId = body.conversationId && UUID.test(body.conversationId) ? body.conversationId : crypto.randomUUID();
    const target = typeof body.target === "string" && body.target ? body.target : "auto";
    const team = agents.filter((a) => a.mode === "advisor");

    const { data: hist } = await db.from("office_messages")
      .select("role, agent_id, content")
      .eq("user_id", userId)
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false })
      .limit(8);
    const history = transcript((hist ?? []).reverse(), agents);

    const out: ChatMessage[] = [];
    let spoken = "";

    try {
      const direct = target !== "auto" ? team.find((a) => a.id === target) : undefined;
      if (target !== "auto" && !direct) return json({ error: "That agent is not available yet" }, 400, origin);

      if (direct) {
        const text = await askLLM(n8nBaseUrl, webhookSecret, agentPrompt(direct, history, message, language));
        out.push({ role: "assistant", agentId: direct.id, name: direct.name, content: text });
        spoken = text;
      } else {
        const raw = await askLLM(n8nBaseUrl, webhookSecret, charliePrompt(team, history, message, language));
        const route = parseRoute(raw);
        const sub = route.delegate ? team.find((a) => a.id === route.delegate) : undefined;
        out.push({ role: "assistant", agentId: "charlie", name: "Charlie", content: route.say, delegatedTo: sub?.id });
        spoken = route.say;
        if (sub) {
          const text = await askLLM(n8nBaseUrl, webhookSecret, agentPrompt(sub, history, message, language, route.say));
          out.push({ role: "assistant", agentId: sub.id, name: sub.name, content: text });
          spoken = `${route.say} ${text}`;
        }
      }
    } catch (err) {
      console.error("office chat error:", err);
      return json({
        backendConfigured: true,
        backendConnected: false,
        error: "Unable to reach the n8n chat webhook. Check that n8n is running, the workflow is active and N8N_BASE_URL is correct.",
      }, 502, origin);
    }

    // Voice (optional, never blocks the text reply)
    let audioBase64: string | undefined;
    let audioMimeType = "audio/mpeg";
    let ttsError: string | undefined;
    if (voice) {
      try {
        const t = await callN8n(n8nBaseUrl, "charlie-tts", ttsSecret!, { message: spoken.slice(0, MAX_SPOKEN), language }, 45000);
        if (typeof t.audioBase64 === "string" && t.audioBase64) {
          audioBase64 = t.audioBase64;
          if (typeof t.audioMimeType === "string") audioMimeType = t.audioMimeType;
        } else {
          ttsError = "The voice workflow returned no audio.";
        }
      } catch (err) {
        console.error("office tts error:", err);
        ttsError = "Voice is unavailable right now (charlie-tts did not respond).";
      }
    }

    // Persist
    const rows = [
      { user_id: userId, conversation_id: conversationId, role: "user", agent_id: null, content: message, delegated_to: null },
      ...out.map((m) => ({
        user_id: userId,
        conversation_id: conversationId,
        role: "agent",
        agent_id: m.agentId,
        content: m.content,
        delegated_to: m.delegatedTo ?? null,
      })),
    ];
    const { error: insertError } = await db.from("office_messages").insert(rows);
    if (insertError) console.error("office persist error:", insertError.message);

    return json({
      backendConfigured: true,
      backendConnected: true,
      conversationId,
      messages: out,
      audioBase64,
      audioMimeType,
      ttsError,
    }, 200, origin);
  }

  return json({ error: "Unsupported action" }, 400, origin);
});
