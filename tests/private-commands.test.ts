import {expect, it, vi} from "vitest";
import {handleUpdate} from "../src/worker.js";
import {alias, privateTelegram} from "../src/private-policy.js";
import {sendMessage, sendMessageWithResult} from "../src/telegram-api.js";
import {failedRunIssues, failedRunRefs} from "../src/local-board.js";

vi.mock("../src/local-board.js", async original => ({
  ...await original<typeof import("../src/local-board.js")>(), failedRunIssues:vi.fn(),
}));

const chat = "50001";
const companyId = "team";
const cfg = {defaultChatId:chat, allowedTelegramChatIds:[chat], allowedTelegramUserIds:[chat],
  telegramActorMappings:{[chat]:"owner"}} as any;

function fixture(ok=true) {
  const messages:string[]=[];
  const denied=vi.fn(async()=>{throw Error("Missing or unknown invocation scope")});
  const http=privateTelegram({chat,token:"offline-test"},async(url,init)=>{
    if(String(url).endsWith("/sendMessage")) messages.push(JSON.parse(String(init?.body)).text);
    return new Response(JSON.stringify(ok?{ok:true,result:{message_id:7}}:{ok:false,description:"Forbidden"}));
  });
  const ctx={
    http, metrics:{write:denied}, logger:{warn:vi.fn(),error:vi.fn()},
    state:{get:async(key:any)=>key.stateKey==="chat_"+chat?{companyId}:null},
    companies:{get:async()=>({issuePrefix:"TEAM"})},
    agents:{list:vi.fn(async()=>[{id:"lead",name:"Lead",status:"idle"}])},
    issues:{get:vi.fn(),list:vi.fn(async()=>[{identifier:"TEAM-1",title:"Sample",status:"todo"}])}
  };
  const command=(text:string)=>handleUpdate(ctx as any,alias,cfg,{
    update_id:1,message:{message_id:1,chat:{id:+chat,type:"private"},from:{id:+chat},text}
  },"");
  return {ctx,command,messages,denied};
}

it.each([["/status","Paperclip Status"],["/issues","Sample"],["/agents","Lead"],["/help","/status"]])(
  "serves %s once if Paperclip rejects metrics",async(text,expected)=>{
    const {command,messages,denied}=fixture();
    await command(text);
    expect(denied).toHaveBeenCalled();
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(expected);
  });
it("retains Telegram message IDs when the post-delivery metric fails",async()=>{
  const {ctx,messages}=fixture();
  await expect(sendMessage(ctx as any,alias,chat,"Question")).resolves.toBe(7);
  expect(messages).toEqual(["Question"]);
});
it("keeps the original send error when even the failure metric is rejected",async()=>{
  const {ctx}=fixture(false);
  await expect(sendMessageWithResult(ctx as any,alias,chat,"Test")).resolves.toMatchObject({
    messageId:null,errorDescription:"Forbidden"
  });
});
it("handles an immediate metrics exception without waiting or resending",async()=>{
  const {command,messages,denied}=fixture();
  denied.mockImplementation(()=>{throw Error("Missing or unknown invocation scope")});
  await command("/status");
  expect(messages).toHaveLength(1);
  expect(messages[0]).toContain("Paperclip Status");
});
it("does not mistake an actual data failure for a question or expose the error",async()=>{
  const {ctx,command,messages}=fixture();
  ctx.agents.list.mockRejectedValueOnce(Error("private host details"));
  await command("/agents");
  expect(messages).toHaveLength(1);
  expect(messages[0]).toContain("/agents");
  expect(messages[0]).not.toMatch(/question|private host details|connect/);
});

const failed = {id:"lead",name:"Team_Lead",status:"error",lifecycleState:"ready",
  orgChainHealth:{status:"healthy"},errorReason:"read ECONNRESET private host details"};
it.each([["done","✅","completed"],["blocked","⛔","blocked"],["in_progress","🟠","in progress"]])(
  "reports an independent %s issue state after a failed run", async(status,icon,label)=>{
    const {ctx,command,messages}=fixture();
    ctx.agents.list.mockResolvedValueOnce([failed,{id:"other",name:"Other",status:"idle"}]);
    vi.mocked(failedRunIssues).mockResolvedValueOnce(new Map([["lead","task"]]));
    ctx.issues.get.mockResolvedValueOnce({id:"task",companyId,identifier:"TEAM-7",status});
    await command("/agents");
    expect(failedRunIssues).toHaveBeenLastCalledWith(companyId,"owner",["lead"]);
    expect(ctx.issues.get).toHaveBeenCalledWith("task",companyId);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("🔴 *Team\\_Lead*");
    expect(messages[0]).toContain("connection was lost");
    expect(messages[0]).toContain(icon+" TEAM\\-7 "+label);
    expect(messages[0]).toContain("Ready for new tasks");
    expect(messages[0]).toContain("Other");
    expect(messages[0]).not.toContain("private host details");
  });
it("keeps the roster and avoids a readiness claim if diagnostics are incomplete",async()=>{
  const {ctx,command,messages}=fixture();
  ctx.agents.list.mockResolvedValueOnce([{...failed,lifecycleState:"blocked",errorReason:"sensitive diagnostic"}]);
  vi.mocked(failedRunIssues).mockRejectedValueOnce(Error("private host details"));
  await command("/agents");
  expect(messages[0]).toContain("The last run failed");
  expect(messages[0]).toContain("Readiness for new tasks is unknown");
  expect(messages[0]).not.toMatch(/sensitive|private host|Ready for new|completed/);
  expect(ctx.issues.get).not.toHaveBeenCalled();
});
it("does not display another company's issue or claim readiness with an invalid manager",async()=>{
  const {ctx,command,messages}=fixture();
  ctx.agents.list.mockResolvedValueOnce([{...failed,orgChainHealth:{status:"invalid"}}]);
  vi.mocked(failedRunIssues).mockResolvedValueOnce(new Map([["lead","task"]]));
  ctx.issues.get.mockResolvedValueOnce({id:"task",companyId:"other",identifier:"OTHER-1",status:"done"});
  await command("/agents");
  expect(messages[0]).toContain("Readiness for new tasks is unknown");
  expect(messages[0]).not.toMatch(/OTHER|completed/);
});
it("returns only matching issue references from the latest failed run",async()=>{
  const company="11111111-1111-4111-8111-111111111111";
  const agentId="22222222-2222-4222-8222-222222222222";
  const issueId="33333333-3333-4333-8333-333333333333";
  const run={companyId:company,agentId,issueId,status:"failed",stderrExcerpt:"private"};
  const api=vi.fn().mockResolvedValueOnce([run]).mockResolvedValueOnce([{...run,status:"succeeded"},run])
    .mockResolvedValueOnce([{...run,companyId:"other"}]).mockResolvedValueOnce([{...run,agentId:"other"}]);
  const board={targets:{company},owner:"owner",api};
  expect(await failedRunRefs(board,[agentId])).toEqual([{agentId,issueId}]);
  expect(api).toHaveBeenCalledWith("/companies/"+company+"/heartbeat-runs?agentId="+agentId+"&limit=1&summary=true");
  for(let n=0;n<3;n++)expect(await failedRunRefs(board,[agentId])).toEqual([]);
  expect(await failedRunRefs(board,["invalid?agent"])).toEqual([]);
  expect(api).toHaveBeenCalledTimes(4);
});
