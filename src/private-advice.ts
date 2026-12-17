import type {PluginContext} from "@paperclipai/plugin-sdk";
import {existsSync, readFileSync, readdirSync, renameSync, writeFileSync, unlinkSync} from "node:fs";
import {dirname,join} from "node:path";
import {alias,settings} from "./private-policy.js";
import {fingerprint} from "./local-board.js";
import {loadCard,type QuestionCard} from "./question-cards.js";
import {escapeMarkdownV2,sendMessage} from "./telegram-api.js";

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export const adviceButton="qc:ask-codex";
export function advicePath(){
  try {
    const dir=join(dirname(settings().boardModule),"Handoff");
    if(existsSync(join(dir,"enabled")))return dir;
  }catch{/* Standalone builds have no local handoff worker. */}
  return undefined;
}

export async function currentQuestion(ctx:PluginContext,card:QuestionCard,company:string,owner:string){
  if(!uuid.test(card.interactionId)||!uuid.test(card.issueId)||!card.boardDigest||
     !owner||card.companyId!==company||card.ownerUserId!==owner||card.kind!=="ask_user_questions")return false;
  const rows=await ctx.issues.listInteractions(card.issueId,company) as unknown as Record<string,unknown>[];
  return rows.some(t=>t.id===card.interactionId&&t.companyId===company&&t.issueId===card.issueId&&
    t.kind==="ask_user_questions"&&t.status==="pending"&&t.addresseeUserId===owner&&!t.addresseeAgentId&&
    !!t.createdByAgentId&&fingerprint(t)===card.boardDigest);
}

export async function askAdvice(ctx:PluginContext,card:QuestionCard,company:string,owner:string,dir=advicePath()){
  if(!dir)return "Codex is unavailable.";
  if(!await currentQuestion(ctx,card,company,owner))return "This question changed or closed.";
  const base=join(dir,card.interactionId);
  if(existsSync(base+".sent"))return "Advice already sent. Your answer is still yours.";
  try {
    writeFileSync(base+".ask",JSON.stringify({id:card.interactionId,issueId:card.issueId,
      messageId:card.messageId,digest:card.boardDigest}),{flag:"wx",mode:0o600});
  }catch(e){
    if((e as NodeJS.ErrnoException).code==="EEXIST")return "Already requested. No answer submitted.";
    throw e;
  }
  return "Queued for Codex. No answer submitted.";
}

// Claim before sending. A transport timeout is ambiguous, never resend blindly.
export async function deliverAdvice(ctx:PluginContext,chat:string,company:string,owner:string,dir=advicePath()){
  if(!dir||!owner||!chat)return;
  for(const name of readdirSync(dir).filter(n=>n.endsWith(".ready")&&uuid.test(n.slice(0,-6)))){
    const base=join(dir,name.slice(0,-6));
    const request=JSON.parse(readFileSync(base+".ask","utf8"));
    if(!Number.isSafeInteger(request.messageId)||request.id!==name.slice(0,-6))continue;
    const card=await loadCard(ctx,{chatId:chat,messageId:request.messageId});
    if(!card||card.chatId!==chat||card.messageId!==request.messageId||card.issueId!==request.issueId||
       card.interactionId!==request.id||card.boardDigest!==request.digest||!await currentQuestion(ctx,card,company,owner)){
      unlinkSync(base+".ready");
      continue;
    }
    const result=JSON.parse(readFileSync(base+".ready","utf8"));
    if(result.digest!==card.boardDigest||typeof result.text!=="string"||result.text.length>1500)continue;
    const text=/парол|token|токен|секрет|secret|ключ|bearer|password|https?:|[a-z0-9_-]{30,}/i.test(result.text)
      ?"Review the advice in Codex Desktop.":result.text;
    renameSync(base+".ready",base+".sending");
    const delivered=await sendMessage(ctx,alias,chat,escapeMarkdownV2("🤖 Codex · "+card.context.issueIdentifier+
      "\n\n"+text+"\n\nAdvice only. Answer on the original card."),{parseMode:"MarkdownV2",replyToMessageId:request.messageId});
    if(delivered){
      writeFileSync(base+".sent","ok");
      unlinkSync(base+".sending");
    }
  }
}
