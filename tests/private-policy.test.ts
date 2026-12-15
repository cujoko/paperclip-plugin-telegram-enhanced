import {test, expect} from "vitest";
import {privateTelegram,alias} from "../src/private-policy.js";
import {handleUpdate} from "../src/worker.js";
import {BOT_COMMANDS} from "../src/commands.js";

const chat="5010000",pair={chat,token:"offline-test-token"};
const base="https://api.telegram.org/bot"+alias+"/";
const sent:Array<[string,RequestInit]>=[];
const http=privateTelegram(pair, async(url,init)=>{
  sent.push([String(url),init!]);
  return new Response(JSON.stringify({ok:true,result:{message_id:7}}));
});
const post=(args:object)=>({method:"POST",body:JSON.stringify(args)});
test("outbound messages, files and edits are confined to the paired chat",async()=>{
  for(const name of ["sendMessage","sendRichMessage","sendDocument","editMessageText","sendChatAction","getChat"]){
    await expect(http.fetch(base+name,post({chat_id:100,text:"abc"}))).rejects.toThrow();
    await expect(http.fetch(base+name,post({}))).rejects.toThrow();
  }
  const form=new FormData();
  form.append("chat_id",chat);form.append("chat_id","999");
  await expect(http.fetch(base+"sendDocument",{method:"POST",body:form})).rejects.toThrow();
  await expect(http.fetch(base+"sendMessage?chat_id=999",post({chat_id:chat}))).rejects.toThrow();
  await expect(http.fetch(base+"sendMessage",post({chat_id:chat,inline_message_id:"bad"}))).rejects.toThrow();
  for(const url of ["https://example.org/",base+"other","http://127.0.0.1:3100/api/test",base+"getUpdates?url=x"]){
    await expect(http.fetch(url)).rejects.toThrow();
  }
  expect(sent).toHaveLength(0);
  await http.fetch(base+"sendMessage",post({chat_id:chat,text:"hi",reply_markup:{inline_keyboard:[[{text:"Accept",callback_data:"approve"}]]}}));
  const [url,req]=sent[0];
  expect(url).toBe("https://api.telegram.org/bot"+pair.token+"/sendMessage");
  expect(req.redirect).toBe("error");
  expect(req.body).not.toContain("approve");
  expect(req.body).not.toContain(pair.token);
});
test("reject foreign senders, do not accept approvals or tasks by reply",async()=>{
  const ctx={http,metrics:{write:async()=>{}},logger:{warn:()=>{},error:()=>{}}} as any;
  const cfg={allowedTelegramUserIds:[chat],allowedTelegramChatIds:[chat]} as any;
  const update=(from:string)=>({update_id:99,message:{chat:{id:+chat,type:"private"},from:{id:+from},text:"/approve x"}} as any);
  const count=sent.length;
  await handleUpdate(ctx,alias,cfg,update("777"),"");
  expect(sent).toHaveLength(count);
  await handleUpdate(ctx,alias,cfg,update(chat),"");
  expect(sent).toHaveLength(count+1);
  expect(sent.at(-1)?.[1].body).toContain("/status");
});
test("do not log credentials on a transport failure",async()=>{
  const broken=privateTelegram(pair,async(url)=>{throw Error(String(url))});
  await expect(broken.fetch(base+"getMe")).rejects.toThrow(/^Telegram transport failed: getMe$/);
});
test("the private menu publishes only three short labels, leaving /help available by text",async()=>{
  const menu = privateTelegram(pair, async(url,init)=>{
    expect(String(url)).toMatch(/\/setMyCommands$/);
    expect(JSON.parse(String(init?.body)).commands).toEqual([
      {command:"status",description:"Overview"},
      {command:"issues",description:"Open issues"},
      {command:"agents",description:"Agent status"},
    ]);
    return new Response(JSON.stringify({ok:true,result:true}));
  });
  await menu.fetch(base+"setMyCommands",post({commands:BOT_COMMANDS}));
});
