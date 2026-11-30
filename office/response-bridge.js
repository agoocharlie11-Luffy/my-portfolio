// Bridges the current office-api response to the existing chat UI.
// The Edge Function returns { messages: [{ content, ... }], audioBase64, ... };
// the page currently expects a single { reply } string.
(() => {
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const response = await nativeFetch(...args);
    const requestUrl = typeof args[0] === "string" ? args[0] : args[0]?.url;
    if (!response.ok || !requestUrl?.includes("/functions/v1/office-api")) return response;

    let payload;
    try {
      payload = await response.clone().json();
    } catch {
      return response;
    }

    if (!Array.isArray(payload?.messages) || typeof payload.reply === "string") return response;
    const reply = payload.messages
      .map((message) => typeof message?.content === "string" ? message.content.trim() : "")
      .filter(Boolean)
      .join("\n\n");
    if (!reply) return response;

    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.delete("content-encoding");
    return new Response(JSON.stringify({ ...payload, reply }), {
      status: response.status,
      statusText: response.statusText,
      headers
    });
  };
})();
