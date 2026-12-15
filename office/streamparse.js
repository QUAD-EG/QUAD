'use strict';
// Parser for `claude -p --output-format stream-json --verbose --include-partial-messages` (NDJSON on stdout).
// Calls onDelta({type:'delta',text}) for text and onDelta({type:'tool',tool}) when a tool starts (name only, never its input).
// The final answer comes from the `result` line; the text deltas seen so far are the fallback when the run ends without one.
const MAX_LINE = 2 * 1024 * 1024; // same cap as the plain stdout buffer
const NAME_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const SESSION_RE = /^[A-Za-z0-9-]{8,64}$/; // session_id from the init/result lines (used for --resume)

function createStreamParser(onDelta = () => {}) {
  let buf = ''; let result = null; let text = ''; let sawPartial = false; let dropping = false; let sessionId = null;
  const toolSeen = new Set();
  const emit = (e) => { try { onDelta(e); } catch (_) { /* a broken listener must not stop the run */ } };
  const tool = (name, id) => {
    if (typeof name !== 'string' || !NAME_RE.test(name)) return;
    const k = id || name + ':' + toolSeen.size; if (toolSeen.has(k)) return; toolSeen.add(k);
    emit({ type: 'tool', tool: name });
  };
  const addText = (t) => { if (typeof t !== 'string' || !t) return; if (text.length < MAX_LINE) text += t; emit({ type: 'delta', text: t }); };

  function line(s) {
    s = s.trim(); if (!s) return;
    let o; try { o = JSON.parse(s); } catch (_) { return; }
    if (!o || typeof o !== 'object') return;
    if (typeof o.session_id === 'string' && SESSION_RE.test(o.session_id) && (o.type === 'system' || o.type === 'result' || !sessionId)) sessionId = o.session_id;
    if (o.type === 'stream_event' && o.event) {
      const e = o.event;
      if (e.type === 'content_block_delta' && e.delta && e.delta.type === 'text_delta') { sawPartial = true; addText(e.delta.text); }
      else if (e.type === 'content_block_start' && e.content_block && e.content_block.type === 'tool_use') tool(e.content_block.name, e.content_block.id);
    } else if (o.type === 'assistant' && o.message && Array.isArray(o.message.content)) {
      for (const b of o.message.content) {
        if (!b) continue;
        if (b.type === 'tool_use') tool(b.name, b.id);
        else if (b.type === 'text' && !sawPartial) addText(b.text); // no partial events: whole assistant messages are the deltas
      }
      sawPartial = false; // next assistant turn decides again
    } else if (o.type === 'result') result = o;
  }
  return {
    push(chunk) {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (dropping) dropping = false; else line(l); }
      if (buf.length > MAX_LINE) { buf = ''; dropping = true; } // one absurd line: skip it, keep the run
    },
    end() { if (buf && !dropping) line(buf); buf = ''; return { result, text }; },
    get result() { return result; },
    get text() { return text; },
    get sessionId() { return sessionId; },
  };
}

// Hides the trailing ```actions block from live deltas (the server runs it; the owner should not see raw JSON).
function createActionsFilter(onDelta) {
  const MARK = '```actions'; let acc = ''; let sent = 0; let cut = false;
  return (e) => {
    if (e.type !== 'delta') return onDelta(e);
    if (cut) return;
    acc += e.text;
    const at = acc.indexOf(MARK);
    let upto;
    if (at >= 0) { cut = true; upto = at; }
    else { // hold back a possible partial marker at the end
      upto = acc.length;
      for (let k = Math.min(MARK.length - 1, acc.length); k > 0; k--) if (MARK.startsWith(acc.slice(acc.length - k))) { upto = acc.length - k; break; }
    }
    if (upto > sent) { onDelta({ type: 'delta', text: acc.slice(sent, upto) }); sent = upto; }
  };
}

module.exports = { createStreamParser, createActionsFilter, SESSION_RE };
