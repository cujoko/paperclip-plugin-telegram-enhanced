import type { PluginContext } from "@paperclipai/plugin-sdk";
import type { TelegramUpdate } from "./worker.js";
import { getAwaitingText, loadCard, parseCardCallback, parseCardQuestions, renderCard, type QuestionCard } from "./question-cards.js";
import { handleCardCallback, handleCardText } from "./question-card-flow.js";
import { answerCallbackQuery, escapeMarkdownV2, sendMessage } from "./telegram-api.js";
import { alias, activity } from "./private-policy.js";
import { fingerprint } from "./local-board.js";

const sensitive=/парол|token|токен|секрет|secret|ключ|bearer|password|https?:|[a-z0-9_-]{30,}/i;
// "Остановиться" can describe a boundary on the work. Keep "остановить"
// and "остановка" gated, along with all the other high-impact terms.
const decision=/согласов|одобри|подтвер|разреш|доступ|найм|нанять|удал|релиз|депло|продак|боев|публика|оплат|плат[её]ж|расход|покуп|бюджет|слиян|мерж|пуш|коммит|перезапис|approve|confirm|grant|access|deploy|production|\bprod\b|release|merge|delete|destroy|drop|push|commit|publish|payment|hire|sudo|shutdown|перезагру|останов(?!иться(?:[^а-яё]|$))|отключ/iu;

// A statement that printing is forbidden can be context for a read-only
// follow-up. Never exempt a request for permission or an action button.
function needsBoard(visible:string,card:QuestionCard,summary:unknown){
  if(!decision.test(visible))return false;
  if(card.kind!=="ask_user_questions"||card.questions.length!==1)return true;
  const q=card.questions[0];
  const choices=q.options.filter(o=>!o.freeText);
  if(!choices.length||!choices.every(o=>
    /^(?:оставить выпуск закрытым|оставить без изменений|только прочитать (?:чек|документ|запись)(?: №?\s*\d+)?)$/iu.test(o.label.trim())
  ))return true;
  const context=(s:string)=>s.replace(/(^|[.!]\s+|\n)(?:повторная )?печать не разрешена(?=\.|$)/giu,"$1");
  return decision.test([card.title,context(String(summary??"")),card.context.agentName,
    context(q.prompt),q.helpText,...q.options.map(o=>o.label)].join(" "));
}

export function localCard(card: QuestionCard,t:Record<string,unknown>,owner:string|undefined,portal:string){
  const code=card.context.issueIdentifier;
  const url=portal+"/issues/"+code+"#interaction-"+card.interactionId;
  // Do not export the surrounding issue title, comments or unrelated context.
  card.context={issueIdentifier:code,agentName:card.context.agentName};
  const link={text:"Answer in Paperclip",url};
  card.links={issueMd:escapeMarkdownV2(code),issueButton:link};
  const stored=parseCardQuestions(t.payload);
  if(stored.length)card.questions=stored; // includes synthetic options for free text
  for(const field of stored)for(const option of field.options)if(option.freeText)option.label="Custom answer";
  card.submitLabel="Send";
  const prompt=card.kind==="request_confirmation"?card.confirm?.prompt:card.questions.map(q=>q.prompt).join("\n");
  const visible=[card.title,t.summary,card.context.agentName,prompt,...card.questions.flatMap(q=>[q.helpText,...q.options.map(o=>o.label)])].join(" ");
  const safe=!!prompt&&!sensitive.test(visible);
  if(safe&&!needsBoard(visible,card,t.summary)&&owner&&t.addresseeUserId===owner&&!t.addresseeAgentId&&t.createdByAgentId&&
     t.status==="pending"&&card.kind==="ask_user_questions"&&stored.length&&
     stored.every(q=>q.options.length<=12)&&stored.length<=10&&visible.length<=3000){
    card.ownerUserId=owner;
    card.boardDigest=fingerprint(t);
    return renderCard(card,card.links);
  }
  const name=card.context.agentName;
  const sender=name&&!sensitive.test(name)?"🤖 "+name.replace(/[\r\n]+/g," "):"📎 Paperclip";
  return {text:escapeMarkdownV2(sender+"\n"+code+" · Answer needed"+(safe?"\n\n"+prompt.slice(0,1300):"")),keyboard:[[link]]};
}

export async function localUpdate(ctx:PluginContext,update:TelegramUpdate,chat:string,company:string,owner:string):Promise<boolean>{
  const query=update.callback_query;
  const msg=update.message;
  const source=query?.message??msg?.reply_to_message;
  if(!source || (!query&&!msg?.text))return false;
  activity.lastStage="lookup";
  const awaiting=query?null:await getAwaitingText(ctx,chat);
  const ref={chatId:chat,messageId:awaiting?.promptId===source.message_id?awaiting.messageId:source.message_id};
  const card=await loadCard(ctx,ref);
  const from=query?.from??msg?.from;
  const valid=String(from?.id)===chat&&String((query?.message??msg)?.chat.id)===chat&&
    source.from?.is_bot&&card?.kind==="ask_user_questions"&&card.boardDigest&&
    card.ownerUserId===owner&&card.companyId===company&&card.chatId===chat&&card.messageId===ref.messageId;
  if(!valid){
    activity.lastStage="invalid";
    if(query)await answerCallbackQuery(ctx,alias,query.id,"Open the current question in Paperclip.");
    return true;
  }
  const deps={ctx,token:alias,baseUrl:"http://127.0.0.1:3100",telegramActorMappings:{[chat]:owner}};
  if(query){
    const cb=parseCardCallback(query.data??"");
    if(!cb||(cb.type!=="option"&&cb.type!=="submit")){
      await answerCallbackQuery(ctx,alias,query.id,"Approvals are only available in Paperclip.");
      return true;
    }
    activity.lastStage="callback";
    await handleCardCallback(deps,query,ref,cb);
    activity.lastStage="handled";
    return true;
  }
  const text=msg!.text!.trim();
  if("forward_origin" in msg!||"via_bot" in msg!||"sender_chat" in msg!||text.startsWith("/")||
     !text||text.length>4096||sensitive.test(text)||!card.questions.some(q=>!q.options.length||q.options.some(o=>o.freeText))){
    await sendMessage(ctx,alias,chat,"Answer not sent. Choose an option or open the issue in Paperclip.");
    return true;
  }
  activity.lastStage="reply";
  await handleCardText(deps,msg!,ref,text);
  activity.lastStage="handled";
  return true;
}
