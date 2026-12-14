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

type PendingRef = {issueId: string; id: string};
type ListRequest = {pending: true; company: string; owner: string};
type FailedRunsRequest = {failedAgents: string[]; company: string; owner: string};
type RunRef = {agentId: string; issueId: string};

// Only the latest run can explain the current error. Never return logs, errors
// or titles from the Board process. The worker reads issues via its own SDK.
export async function failedRunRefs(board: Board, ids: string[]): Promise<RunRef[]> {
  const {company} = board.targets;
  if (!uuid.test(company) || !Array.isArray(ids) || ids.length > 20 || !ids.every(id => typeof id === "string" && uuid.test(id)))
    return [];
  const refs = await Promise.all([...new Set(ids)].map(async agentId => {
    try {
      const [run] = await board.api("/companies/" + company + "/heartbeat-runs?agentId=" + agentId + "&limit=1&summary=true");
      if (run?.companyId === company && run.agentId === agentId && ["failed", "timed_out"].includes(run.status)
          && typeof run.issueId === "string" && uuid.test(run.issueId))
        return {agentId, issueId: run.issueId as string};
    } catch { /* Leave this agent's issue out if the host is unavailable. */ }
    return null;
  }));
  return refs.filter((ref): ref is RunRef => ref !== null);
}

export async function failedRunIssues(company: string, owner: string, failedAgents: string[]): Promise<Map<string, string>> {
  const output = await callHelper({company, owner, failedAgents});
  const refs: RunRef[] = output.startsWith("[") ? JSON.parse(output) : [];
  return new Map(refs.filter(ref => failedAgents.includes(ref.agentId) && uuid.test(ref.issueId))
    .map(ref => [ref.agentId, ref.issueId]));
}

// Only return references. The plugin rechecks the full question via its SDK
// immediately before delivery, and the helper rechecks again before writing.
export async function listPending(board: Board): Promise<PendingRef[]> {
  const {company} = board.targets;
  if (!uuid.test(company) || !board.owner) throw Error("Invalid Board pairing");
  const refs = new Map<string, PendingRef>();
  const cursors = new Set<string>();
  let cursor = "";
  do {
    if (cursors.has(cursor)) throw Error("Repeated attention cursor");
    cursors.add(cursor);
    const feed = await board.api("/companies/" + company + "/attention?view=mine&limit=100"
      + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""));
    if (feed.companyId !== company || !Array.isArray(feed.items)) throw Error("Invalid attention feed");
    for (const item of feed.items) {
      const {subject, relatedIssue, resolverAudience} = item;
      if (item.companyId !== company || item.sourceKind !== "issue_thread_interaction" ||
          subject?.kind !== "interaction" || subject.status !== "pending" ||
          item.detail?.kind !== "questions" || resolverAudience?.addresseeUserId !== board.owner ||
          resolverAudience.addresseeAgentId || item.archivedAt || item.dismissal ||
          Date.parse(item.snoozedUntil) > Date.now() ||
          !uuid.test(subject.id) || !uuid.test(relatedIssue?.id)) continue;
      refs.set(subject.id, {id: subject.id, issueId: relatedIssue.id});
    }
    cursor = feed.nextCursor ?? "";
    if (typeof cursor !== "string") throw Error("Invalid attention cursor");
  } while (cursor);
  return [...refs.values()];
}

const entry=fileURLToPath(import.meta.url);
function callHelper(request:Request|ListRequest|FailedRunsRequest|{check:true;company:string;owner:string}):Promise<string>{
  return new Promise(done=>{
    const child=execFile(process.execPath,[entry,"--local-board"],{
      windowsHide:true,timeout:"failedAgents" in request?6000:48000,
      maxBuffer:"pending" in request?1024*1024:4096,encoding:"utf8",
      env:{SystemRoot:"C:\\Windows",windir:"C:\\Windows",SystemDrive:"C:",PATH:"C:\\Windows\\System32"}
    },(err,out)=>{
      done(err?"unavailable":out.trim());
    });
    child.stdin?.on("error",()=>{});
    child.stdin?.end(JSON.stringify(request));
  });
}
export async function useBoard(request:Request|{check:true;company:string;owner:string}):Promise<Outcome>{
  const result=await callHelper(request) as Outcome;
  return ["answered","closed","denied","connected"].includes(result)?result:"unavailable";
}

export async function pendingQuestions(company:string,owner:string):Promise<PendingRef[]>{
  const output=await callHelper({pending:true,company,owner});
  const refs=output.startsWith("[")?JSON.parse(output):null;
  if(!Array.isArray(refs)||!refs.every(r=>uuid.test(r?.id)&&uuid.test(r?.issueId)))
    throw Error("Question list unavailable");
  return refs;
}
export function answerCard(card:QuestionCard, answers:InteractionAnswer[]):Promise<Outcome>{
  if(card.kind!=="ask_user_questions"||!card.ownerUserId||!card.boardDigest)return Promise.resolve("denied");
  return useBoard({company:card.companyId,owner:card.ownerUserId,issueId:card.issueId,
    id:card.interactionId,digest:card.boardDigest,answers});
}
async function run():Promise<string>{
  let input="";
  process.stdin.setEncoding("utf8");
  for await(const part of process.stdin){ input+=part; if(input.length>300000)return "denied"; }
  const req=JSON.parse(input);
  const board:Board=createRequire(import.meta.url)(settings().boardModule);
  if(req.owner!==board.owner||req.company!==board.targets.company)return "denied";
  const identity=await board.api("/cli-auth/me");
  if(identity.userId!==board.owner||!identity.companyIds.includes(board.targets.company))return "denied";
  if(req.pending===true)return JSON.stringify(await listPending(board));
  if("failedAgents" in req)return JSON.stringify(await failedRunRefs(board,req.failedAgents));
  return req.check===true?"connected":submit(board,req);
}
if(process.argv[2]==="--local-board"&&resolve(process.argv[1])===entry){
  run().then(result=>process.stdout.write(result)).catch(()=>process.stdout.write("unavailable"));
}
