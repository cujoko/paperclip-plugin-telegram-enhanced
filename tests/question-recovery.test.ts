import {afterEach, expect, it, vi} from "vitest";
import {createTestHarness, type TestHarness} from "@paperclipai/plugin-sdk/testing";
import manifest from "../src/manifest.js";
import {BOT_CONNECTION_SCOPE, plugin} from "../src/worker.js";
import {listPending, pendingQuestions} from "../src/local-board.js";
import {activity, alias} from "../src/private-policy.js";

const company = "11111111-1111-4111-8111-111111111111";
const issueId = "22222222-2222-4222-8222-222222222222";
const id = "33333333-3333-4333-8333-333333333333";
const owner = "test-owner", chat = "50001";
const settings = {company, issuePrefix:"TEAM", publicUrl:"https://example.org"};
vi.mock("../src/private-policy.js", async original => ({
  ...await original<typeof import("../src/private-policy.js")>(), settings: () => settings,
}));
vi.mock("../src/local-board.js", async original => ({
  ...await original<typeof import("../src/local-board.js")>(), pendingQuestions:vi.fn(),
}));

const item = {
  sourceKind:"issue_thread_interaction", companyId:company, detail:{kind:"questions"},
  resolverAudience:{addresseeUserId:owner}, relatedIssue:{id:issueId},
  subject:{id, kind:"interaction",status:"pending"},
};
it("follows cursors and returns only deduplicated IDs for pending owner questions",async()=>{
  const api=vi.fn().mockResolvedValueOnce({companyId:company,items:[
    {...item,resolverAudience:{addresseeUserId:"other"}}, {...item,archivedAt:"yesterday"},
    {...item,detail:{kind:"confirmation"}}, {...item,subject:{...item.subject,status:"answered"}},
    {...item,relatedIssue:{id:"../unexpected"}}, {...item,companyId:"other"}
  ],nextCursor:"a+b/"}).mockResolvedValueOnce({companyId:company,items:[item,item]});
  expect(await listPending({owner,targets:{company},api})).toEqual([{id,issueId}]);
  expect(api.mock.calls[1][0]).toContain("&cursor=a%2Bb%2F");
  api.mockResolvedValue({companyId:company,items:[],nextCursor:"same"});
  await expect(listPending({owner,targets:{company},api})).rejects.toThrow("Repeated");
});

let h:TestHarness;
afterEach(async()=>{
  if(h)await h.emit("plugin.stopping" as never,{});
  vi.clearAllMocks();
});
async function start(prompt:string, changes:object={}, failSend=false) {
  h=createTestHarness({manifest});
  const messages:any[]=[];
  h.ctx.http.fetch=async (url,options)=>{
    if(String(url).endsWith("/sendMessage")){
      messages.push(JSON.parse(String(options?.body)));
      if(failSend)return new Response('{"ok":false,"description":"offline"}');
    }
    return new Response('{"ok":true,"result":{"message_id":77}}');
  };
  await h.ctx.state.set(BOT_CONNECTION_SCOPE,{botToken:alias});
  h.seed({
    companies:[{id:company,name:"Team",issuePrefix:"TEAM"}] as never,
    issues:[{id:issueId,companyId:company,identifier:"TEAM-10",title:"Example",status:"in_review"}] as never,
    issueInteractions:[{id,issueId,companyId:company,status:"pending",kind:"ask_user_questions",
      addresseeUserId:owner,createdByAgentId:"agent",payload:{questions:[{id:"plan",prompt,
        selectionMode:"single",options:[{id:"build",label:"Только собрать"},{id:"custom",freeText:true}]}]},
      ...changes}] as never,
  });
  await plugin.definition.setup(h.ctx);
  await plugin.definition.onConfigChanged?.({
    defaultChatId:chat,enableCommands:false,enableInbound:false,
    telegramActorMappings:{[chat]:owner}, userChatMappings:{[owner]:chat},
  },{companyId:company} as never);
  return {messages,restore:()=>{failSend=false}};
}
const scan=()=>h.runJob("sync-question-cards");
const missed=[{id,issueId}];

it.each([null, owner])("keeps agent questions out of Telegram even with user %s",async user=>{
  vi.mocked(pendingQuestions).mockResolvedValue([]);
  const {messages}=await start("Verify access",{
    addresseeAgentId:"reviewer",addresseeUserId:user,effectiveResolverPolicy:"anyone",
  });
  await h.emit("issue.interaction.created" as never,{}, {companyId:company,entityType:"issue",entityId:issueId});
  await h.emit("agent.run.finished",{issueId},{companyId:company,entityType:"heartbeat_run",entityId:"run"});
  await scan();
  expect(messages).toEqual([]);
});
it("still delivers an owner's question once through events",async()=>{
  vi.mocked(pendingQuestions).mockResolvedValue([]);
  const {messages}=await start("Choose a color");
  await h.emit("issue.interaction.created" as never,{}, {companyId:company,entityType:"issue",entityId:issueId});
  await h.emit("agent.run.finished",{issueId},{companyId:company,entityType:"heartbeat_run",entityId:"run"});
  expect(messages).toHaveLength(1);
  expect(messages[0].reply_markup.inline_keyboard[0][0].callback_data).toBe("qc:o:0:0");
});

it("sends issue completions silently without muting questions in the same chat",async()=>{
  vi.mocked(pendingQuestions).mockResolvedValue(missed);
  const {messages}=await start("Choose a color");
  expect(messages).toHaveLength(1);
  expect(messages[0].text).toContain("Choose a color");
  expect(messages[0].disable_notification).toBeUndefined();
  await h.emit("issue.updated",{status:"done",identifier:"TEAM-10",title:"Example",comment:"Finished"},
    {companyId:company,entityType:"issue",entityId:issueId});
  expect(messages).toHaveLength(2);
  expect(messages[1].text).toContain("Issue Completed");
  expect(messages[1].disable_notification).toBe(true);
});

it("recovers an actionable question on startup and skips later scans and events",async()=>{
  vi.mocked(pendingQuestions).mockResolvedValue(missed);
  const {messages}=await start("Собрать макет и остановиться до установки?");
  expect(messages).toHaveLength(1);
  expect(messages[0].text).toContain("Собрать макет и остановиться до установки");
  expect(messages[0].text).toContain("Tap an option");
  const labels=messages[0].reply_markup.inline_keyboard.flat().map((button:any)=>button.text);
  expect(labels).toEqual(expect.arrayContaining(["Только собрать","✍️ Custom answer","Answer in Paperclip"]));
  expect(messages[0].reply_markup.inline_keyboard.flat()[0].callback_data).toBe("qc:o:0:0");
  await scan();
  expect(activity.scanSkipped).toBe(1);
  await h.emit("agent.run.finished",{issueId},{companyId:company,entityType:"heartbeat_run",entityId:"run"});
  expect(messages).toHaveLength(1);
});
it("retries after a Board outage and preserves reply buttons on questions about stopping a server",async()=>{
  vi.mocked(pendingQuestions).mockRejectedValueOnce(Error("offline")).mockResolvedValue(missed);
  const {messages}=await start("Остановить сервер?");
  expect(activity.scanErrors).toBe(1);
  await scan();
  await scan();
  expect(messages).toHaveLength(1);
  expect(messages[0].reply_markup.inline_keyboard.flat().map((b:any)=>b.callback_data).filter(Boolean))
    .toEqual(["qc:o:0:0","qc:o:0:1"]);
});
it("retries a failed Telegram delivery without resending after success",async()=>{
  vi.mocked(pendingQuestions).mockResolvedValue(missed);
  const {messages,restore}=await start("Какой вариант?",{},true);
  expect(activity.scanErrors).toBe(1);
  messages.length=0;
  restore();
  await scan();
  await scan();
  expect(messages).toHaveLength(1);
});
it.each([{status:"answered"},{kind:"request_confirmation"},{addresseeUserId:"other"},{addresseeAgentId:"other"}])(
  "checks current interaction before sending %j",async changes=>{
    vi.mocked(pendingQuestions).mockResolvedValue(missed);
    const {messages}=await start("Какой вариант?",changes);
    expect(messages).toEqual([]);
  },
);
