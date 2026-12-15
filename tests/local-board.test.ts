import { test, expect, vi } from "vitest";
import { submit, fingerprint, answerCard } from "../src/local-board.js";
import { localCard } from "../src/local-questions.js";
import { alias, privateTelegram, pairState } from "../src/private-policy.js";
import { cardFromInteraction, saveCard } from "../src/question-cards.js";
import { handleUpdate } from "../src/worker.js";

vi.mock("../src/local-board.js", async (real) => ({
  ...await real<typeof import("../src/local-board.js")>(),
  answerCard: vi.fn(async () => "answered")
}));

const chat = "50001", owner = "owner", company = "team";
const issueId = "11111111-1111-4111-8111-111111111111";
const id = "22222222-2222-4222-8222-222222222222";
const q = {
  id: "color", prompt: "Какой цвет выбрать?", selectionMode: "single", required: true,
  allowOther: true, options: [{id:"red",label:"Красный"},{id:"custom",freeText:true}]
};
const t = { id, issueId, companyId:company, createdByAgentId:"agent", status:"pending",
  kind:"ask_user_questions", addresseeUserId:owner, payload:{questions:[q]} };
const answers = [{questionId:q.id,optionIds:["red"]}];
const request = {company, issueId, id, owner, digest:fingerprint(t), answers};
const portal = "https://example.org/TEAM";

test("Board forwards only a verified question response and strips extra properties",async()=>{
  for(const a of [answers[0],{questionId:q.id,optionIds:["custom"],otherText:"Синий"}]){
    const api = vi.fn().mockResolvedValueOnce([t]).mockResolvedValueOnce({id,status:"answered",resolvedByUserId:owner});
    expect(await submit({owner,targets:{company},api},{...request,answers:[{...a,...{extra:true}}]})).toBe("answered");
    expect(api.mock.calls).toEqual([["/issues/"+issueId+"/interactions"],
      ["/issues/"+issueId+"/interactions/"+id+"/respond","POST",{answers:[a]}]]);
  }
});

test("reject replays, confirmations, changes, invalid choices and other owners before POST",async()=>{
  for(const diff of [{status:"answered"},{kind:"request_confirmation"},{title:"changed"},
    {companyId:"other"},{addresseeUserId:"other"},{addresseeAgentId:"agent"},{createdByAgentId:null}]){
    const api = vi.fn().mockResolvedValue([{...t,...diff}]);
    expect(await submit({owner,targets:{company},api},request)).not.toBe("answered");
    expect(api).toHaveBeenCalledTimes(1);
  }
  for(const change of [{owner:"other"},{company:"other"},{issueId:"../"},
    {answers:[]},{answers:[...answers,...answers]},
    ...[["unknown"],["custom"],["red","red"]].map(optionIds=>({answers:[{questionId:q.id,optionIds}]}))]){
    const api = vi.fn().mockResolvedValue([t]);
    expect(await submit({owner,targets:{company},api},{...request,...change})).toBe("denied");
    expect(api.mock.calls.every(c=>c.length===1)).toBe(true);
  }
});

test("private question shows the full vetted context and keeps the buttons visible",()=>{
  const helpText="Пример пояснения. ".repeat(30)+"Конец";
  for (const context of [helpText,helpText+" пароль"]){
    const interaction = {...t,payload:{questions:[{...q,helpText:context}]}};
    const card = cardFromInteraction(interaction,{issueIdentifier:"TEAM-1",issueTitle:"private"})!;
    const out=localCard(card,interaction,owner,portal);
    if(context===helpText){
      expect(out.richHtml).toContain(q.prompt);
      expect(out.richHtml).toContain("<p>"+helpText+"</p>");
      expect(out.richHtml).not.toContain("<details");
      expect(out.richHtml).not.toContain("private");
      expect(out.keyboard.flat()).toContainEqual(expect.objectContaining({callback_data:"qc:o:0:0"}));
    }else{
      expect(out.richHtml).toBeUndefined();
      expect(out.text).not.toContain("пароль");
    }
  }
});

test("ordinary questions keep choices and custom replies regardless of decision wording",()=>{
  for(const prompt of ["Повторная печать не разрешена. Как продолжить выпуск?",
    "Подтвердить оплату?", "Какой коммит войдёт в релиз?", "Deploy to production?"]){
    const interaction={...t,summary:"Согласование",payload:{questions:[{...q,prompt,options:[
      {id:"later",label:"Отложить"},{id:"yes",label:"Разрешить"},{id:"custom",freeText:true}
    ]}]}};
    const card=cardFromInteraction(interaction,{issueIdentifier:"TEAM-1"})!;
    const out=localCard(card,interaction,owner,portal);
    expect(card.boardDigest).toBe(fingerprint(interaction));
    expect(out.keyboard.flat().map(b=>b.callback_data).filter(Boolean)).toEqual(["qc:o:0:0","qc:o:0:1","qc:o:0:2"]);
    expect(out.keyboard.flat().some(b=>b.text.includes("Custom answer"))).toBe(true);
  }
});

test("sensitive questions are withheld and formal confirmations remain web-only",()=>{
  const prompt="Подтвердить оплату?";
  for(const interaction of [
    {...t,payload:{questions:[{...q,prompt:"Назови пароль"}]}},
    {...t,kind:"request_confirmation",payload:{prompt}}
  ]){
    const card=cardFromInteraction(interaction,{issueIdentifier:"TEAM-1"})!;
    const out=localCard(card,interaction,owner,portal);
    expect(card.boardDigest).toBeUndefined();
    expect(out.keyboard.flat()).toEqual([{text:"Answer in Paperclip",url:expect.stringContaining(portal)}]);
    expect(out.text).not.toContain("пароль");
  }
});

async function setup(){
  vi.mocked(answerCard).mockClear();
  const messages:any[]=[];
  const http = privateTelegram({chat,token:"test"},async(_,init)=>{
    messages.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ok:true,result:{message_id:99}}));
  },portal);
  const state=new Map<string,unknown>([["chat_"+chat,{companyId:company}]]);
  const ctx={ http,metrics:{write:vi.fn()},logger:{warn:vi.fn(),error:vi.fn()},state:{
    get:async(k:any)=>structuredClone(state.get(k.stateKey))??null,
    set:async(k:any,v:any)=>state.set(k.stateKey,structuredClone(v))
  }} as any;
  const cfg={allowedTelegramUserIds:[chat],allowedTelegramChatIds:[chat],telegramActorMappings:{[chat]:owner}} as any;
  const ref={chatId:chat,messageId:8};
  const card=Object.assign(cardFromInteraction(t,{issueIdentifier:"TEAM-1",issueTitle:"private"})!,ref);
  const out=localCard(card,t,owner,portal);
  expect(out.text).not.toContain("private");
  expect(card.boardDigest).toBe(request.digest);
  await saveCard(ctx,ref,card);
  const message={message_id:8,from:{is_bot:true},chat:{id:+chat,type:"private"}};
  const send=(v:object)=>handleUpdate(ctx,alias,cfg,{update_id:3,...v} as any,"");
  const tap=(data:string,user=+chat)=>send({callback_query:{id:"query",message,from:{id:user},data}});
  const reply=(text:string,extra={})=>send({message:{message_id:9,chat:message.chat,
    from:{id:+chat},reply_to_message:message,text,...extra}});
  return {out,tap,reply,messages};
}

test("a private tap submits once, a foreign tap and approval never submit",async()=>{
  const {out,tap}=await setup();
  const data=out.keyboard[0][0].callback_data!;
  await tap(data,5);
  await tap("qc:a");
  expect(answerCard).not.toHaveBeenCalled();
  await tap(data);
  await tap(data);
  expect(answerCard).toHaveBeenCalledTimes(1);
  expect(vi.mocked(answerCard).mock.calls[0][1]).toEqual(answers);
});

test("custom answer requires an explicit reply from the paired private chat",async()=>{
  const {tap,reply,messages}=await setup();
  await tap("qc:o:0:1");
  await tap("qc:o:0:1");
  expect(messages.filter(m=>m.reply_markup?.force_reply)).toHaveLength(1);
  await reply("Синий",{forward_origin:{}});
  await reply("секрет");
  await reply("Синий",{chat:{id:+chat,type:"group"}});
  await reply("Синий",{reply_to_message:undefined});
  expect(answerCard).not.toHaveBeenCalled();
  expect(messages.some(m=>m.reply_markup?.force_reply===true)).toBe(true);
  await reply("Синий",{reply_to_message:{message_id:99,from:{is_bot:true}}});
  expect(vi.mocked(answerCard).mock.calls[0][1]).toEqual([{questionId:q.id,optionIds:["custom"],otherText:"Синий"}]);
});

test("bot-specific company state separates update offsets and identical message IDs",()=>{
  const first=pairState(company,"101",chat), second=pairState(company,"202",chat);
  for(const stateKey of ["telegram-last-update-id","qcard_50001_8","question_cards_open_v1"]){
    const key={scopeKind:"instance" as const,stateKey};
    expect(first(key)).toMatchObject({scopeKind:"company",scopeId:company,stateKey});
    expect(first(key).namespace).not.toEqual(second(key).namespace);
  }
  expect(()=>first({scopeKind:"company",scopeId:"other",stateKey:"x"})).toThrow();
});
