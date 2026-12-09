// Fake ACP agent for the throwaway T3 Code instance: never calls any model, just replies with a fixed
// sample answer (markdown + code block + a tool call) so the real T3 UI renders a full conversation.
const readline = require("readline");
const fs = require("fs");
const LOG = __dirname + "/agent.log";
const log = (s) => { try { fs.appendFileSync(LOG, s + "\n"); } catch {} };
const send = (o) => { const s = JSON.stringify(o); log(">> " + s.slice(0, 300)); process.stdout.write(s + "\n"); };
const notify = (sessionId, update) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ANSWER = [
  "좋아요. 테마 미리보기에 쓸 예시 답변이에요. **굵은 글씨**, *기울임*, `인라인 코드`, [링크](https://example.com)가 모두 들어 있어요.",
  "",
  "## 바꾼 내용",
  "",
  "- 사이드바 배경을 조금 더 어둡게",
  "- 입력창 테두리를 강조색으로",
  "- 코드 블록 모서리를 둥글게",
  "",
  "> 인용문도 이렇게 보여요.",
  "",
  "```ts",
  "export function greet(name: string) {",
  "  const message = `안녕하세요, ${name}!`;",
  "  return message.length > 0 ? message : null;",
  "}",
  "```",
  "",
  "| 역할 | 값 |",
  "| --- | --- |",
  "| canvas | #0b0d12 |",
  "| accent | #6c55ff |",
  "",
  "1. 첫 번째 단계",
  "2. 두 번째 단계",
].join("\n");

let n = 0;
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  log("<< " + line.slice(0, 300));
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined || !msg.method) return; // responses / notifications from the client
  const { id, method, params = {} } = msg;
  const reply = (result) => send({ jsonrpc: "2.0", id, result });
  switch (method) {
    case "initialize":
      return reply({
        protocolVersion: 1,
        agentCapabilities: { loadSession: false, promptCapabilities: { image: false, audio: false, embeddedContext: false } },
        authMethods: [],
        agentInfo: { name: "fake-preview-agent", version: "0.0.1" },
      });
    case "session/new":
      return reply({ sessionId: "fake-session-" + (++n), modes: null, models: null });
    case "session/prompt": {
      const sid = params.sessionId;
      notify(sid, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "테마 파일을 살펴보는 중..." } });
      await sleep(150);
      notify(sid, { sessionUpdate: "tool_call", toolCallId: "call-1", title: "Read theme.t3theme.css", kind: "read", status: "pending", locations: [{ path: "theme.t3theme.css" }] });
      await sleep(150);
      notify(sid, { sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "completed" });
      await sleep(150);
      for (const chunk of ANSWER.match(/[\s\S]{1,120}/g)) { notify(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunk } }); await sleep(30); }
      return reply({ stopReason: "end_turn" });
    }
    default:
      return reply({});
  }
});
