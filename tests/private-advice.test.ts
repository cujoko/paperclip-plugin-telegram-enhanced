import {test,expect,vi} from "vitest";
import {mkdtempSync,existsSync,writeFileSync,readFileSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {askAdvice,currentQuestion,deliverAdvice,adviceButton} from "../src/private-advice.js";
import {fingerprint} from "../src/local-board.js";
import {cardFromInteraction,renderCard,saveCard} from "../src/question-cards.js";
import {sendMessage} from "../src/telegram-api.js";
import {alias,privateTelegram} from "../src/private-policy.js";
vi.mock("../src/telegram-api.js",async original=>({
  ...await original<typeof import("../src/telegram-api.js")>(),sendMessage:vi.fn(async()=>9)
}));
const id="22222222-2222-4222-8222-222222222222";
test("Telegram transport retains only the exact advice callback and no approval",async()=>{
  const out=vi.fn(async(_url:unknown,_input?:RequestInit)=>new Response(JSON.stringify({ok:true,result:true})));
  const api=privateTelegram({chat:"1234",token:"test"},out);
  const keys=[adviceButton,"qc:ask-codex:1","qc:a"].map(callback_data=>[{text:"Test",callback_data}]);
  await api.fetch("https://api.telegram.org/bot"+alias+"/sendMessage",{method:"POST",
    body:JSON.stringify({chat_id:"1234",text:"test",reply_markup:{inline_keyboard:keys}})});
  expect(JSON.parse(String(out.mock.calls[0][1]?.body)).reply_markup.inline_keyboard).toEqual([keys[0]]);
});
const t={id,companyId:"test",issueId:"11111111-1111-4111-8111-111111111111",status:"pending",
  kind:"ask_user_questions",createdByAgentId:"agent",addresseeUserId:"owner",
  payload:{questions:[{id:"one",prompt:"Which?",selectionMode:"single",options:[{id:"red",label:"Red"}]}]}};
const card={...cardFromInteraction(t,{issueIdentifier:"TEST-1",issueTitle:"private"})!,
  chatId:"1234",messageId:1,ownerUserId:"owner",boardDigest:fingerprint(t),askCodex:true};
test("Advice requires a private live question, never a confirmation",async()=>{
  const ctx={issues:{listInteractions:async()=>[t]}} as any;
  expect(renderCard(card,{issueMd:"test"}).keyboard.flat().some(b=>b.callback_data===adviceButton)).toBe(true);
  for(const other of [{status:"answered"},{addresseeAgentId:"agent"},{kind:"request_confirmation"},{title:"modified"}]){
    ctx.issues.listInteractions=async()=>[{...t,...other}];
    expect(await currentQuestion(ctx,card,"test","owner")).toBe(false);
  }
});
test("One click, one recommendation, no submitted decision or exported question text",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"advice-test-"));
  const state=new Map();
  const ctx={issues:{listInteractions:async()=>[t]},state:{
    get:async(k:any)=>state.get(k.stateKey),set:async(k:any,v:any)=>state.set(k.stateKey,v)}} as any;
  try{
    await saveCard(ctx,{chatId:"1234",messageId:1},card);
    expect(await askAdvice(ctx,card,"test","owner",dir)).toMatch(/Queued/);
    expect(await askAdvice(ctx,card,"test","owner",dir)).toMatch(/Already/);
    const base=join(dir,id);
    expect(readFileSync(base+".ask","utf8")).not.toContain("Which");
    writeFileSync(base+".ready",JSON.stringify({digest:card.boardDigest,text:"Example"}));
    await deliverAdvice(ctx,"1234","test","owner",dir);
    await deliverAdvice(ctx,"1234","test","owner",dir);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(existsSync(base+".sent")).toBe(true);
  }finally{rmSync(dir,{recursive:true});}
});
