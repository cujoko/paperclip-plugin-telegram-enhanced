import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { settings } from "./private-policy.js";
import type { InteractionAnswer, QuestionCard } from "./question-cards.js";

type Option = {id:string; freeText?:boolean};
type Field = {id:string; options:Option[]; required?:boolean; selectionMode:string; allowOther?:boolean};
type Interaction = {
  id:string; companyId:string; issueId:string; status:string; kind:string;
  addresseeUserId:string; addresseeAgentId?:string; createdByAgentId?:string;
  title?:string; payload:{questions:Field[]};
};
interface Board {
  owner:string;
  targets:{company:string};
  api:(route:string,method?:string,data?:unknown)=>Promise<any>;
}
type Request = {
  company:string; issueId:string; id:string; owner:string; digest:string; answers:InteractionAnswer[];
};
type Outcome = "answered"|"closed"|"denied"|"unavailable"|"connected";
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

export function fingerprint(t:Record<string,unknown>):string {
  // The host and the HTTP API can serialize fields in different orders.
  return createHash("sha256").update(JSON.stringify([t.title,t.createdByAgentId,t.payload],
    (_key,v)=>v&&typeof v==="object"&&!Array.isArray(v)
      ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)).digest("hex");
}

export function validAnswers(fields:Field[],answers:InteractionAnswer[]):boolean{
  if(!Array.isArray(fields)||!Array.isArray(answers)||!answers.length)return false;
  const seen=new Set<string>();
  for(const a of answers){
    const q=fields.find(f=>f.id===a.questionId);
    if(!q||seen.has(q.id)||!Array.isArray(a.optionIds)||!Array.isArray(q.options))return false;
    seen.add(q.id);
    const ids=new Set(a.optionIds);
    if(ids.size!==a.optionIds.length||(q.selectionMode!=="multi"&&ids.size>1))return false;
    if(a.optionIds.some(id=>!q.options.some(o=>o.id===id)))return false;
    const custom=q.options.find(o=>o.freeText);
    const hasText=typeof a.otherText==="string"&&!!a.otherText.trim()&&a.otherText.length<=4096;
    if(a.otherText!==undefined&&!hasText)return false;
    if(hasText&&!(q.allowOther||custom))return false;
    if(custom&&ids.has(custom.id)!==hasText)return false;
    if(!ids.size&&!hasText)return false;
  }
  return fields.every(q=>q.required===false||seen.has(q.id));
}

// No caller-supplied path, method, Board token, comment, or approval decision.
export async function submit(board:Board,request:Request):Promise<Outcome>{
  const {company,issueId,id,owner,digest,answers}=request;
  if(!uuid.test(issueId)||!uuid.test(id)||company!==board.targets.company||!owner||owner!==board.owner)return "denied";
  const route="/issues/"+issueId+"/interactions";
  const interactions:Interaction[]=await board.api(route);
  const t=interactions.find(row=>row.id===id);
  if(!t||t.status!=="pending")return "closed";
  if(t.companyId!==company||t.issueId!==issueId||t.kind!=="ask_user_questions"||
     t.addresseeUserId!==owner||t.addresseeAgentId||!t.createdByAgentId||
     fingerprint(t)!==digest||!validAnswers(t.payload.questions,answers))return "denied";
  const result=await board.api(route+"/"+id+"/respond","POST",{
    answers:answers.map(({questionId,optionIds,otherText})=>({questionId,optionIds,...(otherText?{otherText}:{})}))
  });
  return result.id===id&&result.status==="answered"&&result.resolvedByUserId===owner?"answered":"unavailable";
}

const entry=fileURLToPath(import.meta.url);
export function useBoard(request:Request|{check:true;company:string;owner:string}):Promise<Outcome>{
  return new Promise(done=>{
    const child=execFile(process.execPath,[entry,"--local-board"],{
      windowsHide:true,timeout:48000,maxBuffer:1024,encoding:"utf8",
      env:{SystemRoot:"C:\\Windows",windir:"C:\\Windows",SystemDrive:"C:",PATH:"C:\\Windows\\System32"}
    },(err,out)=>{
      const result=out.trim() as Outcome;
      done(!err&&["answered","closed","denied","connected"].includes(result)?result:"unavailable");
    });
    child.stdin?.on("error",()=>{});
    child.stdin?.end(JSON.stringify(request));
  });
}
export function answerCard(card:QuestionCard, answers:InteractionAnswer[]):Promise<Outcome>{
  if(card.kind!=="ask_user_questions"||!card.ownerUserId||!card.boardDigest)return Promise.resolve("denied");
  return useBoard({company:card.companyId,owner:card.ownerUserId,issueId:card.issueId,
    id:card.interactionId,digest:card.boardDigest,answers});
}
async function run():Promise<Outcome>{
  let input="";
  process.stdin.setEncoding("utf8");
  for await(const part of process.stdin){ input+=part; if(input.length>300000)return "denied"; }
  const req=JSON.parse(input);
  const board:Board=createRequire(import.meta.url)(settings().boardModule);
  if(req.owner!==board.owner||req.company!==board.targets.company)return "denied";
  const identity=await board.api("/cli-auth/me");
  if(identity.userId!==board.owner||!identity.companyIds.includes(board.targets.company))return "denied";
  return req.check===true?"connected":submit(board,req);
}
if(process.argv[2]==="--local-board"&&resolve(process.argv[1])===entry){
  run().then(result=>process.stdout.write(result)).catch(()=>process.stdout.write("unavailable"));
}
