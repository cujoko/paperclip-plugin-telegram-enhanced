import {expect, it, vi} from "vitest";
import {handleUpdate} from "../src/worker.js";
import {alias, privateTelegram} from "../src/private-policy.js";
import {sendMessage, sendMessageWithResult} from "../src/telegram-api.js";

const chat = "50001";
const companyId = "team";
const cfg = {defaultChatId:chat, allowedTelegramChatIds:[chat], allowedTelegramUserIds:[chat]} as any;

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
    issues:{list:vi.fn(async()=>[{identifier:"TEAM-1",title:"Sample",status:"todo"}])}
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
  expect(messages[0]).not.toMatch(/вопрос|private host details|connect/);
});
