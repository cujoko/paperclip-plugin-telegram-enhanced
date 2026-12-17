import type { PluginContext } from "@paperclipai/plugin-sdk";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isAbsolute } from "node:path";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

export function settings(){
  const file=fileURLToPath(new URL("../private-settings.json",import.meta.url));
  const data=JSON.parse(readFileSync(file,"utf8").replace(/^\uFEFF/,""));
  const {company,publicUrl,issuePrefix,bindingDir,boardModule}=data;
  const url=new URL(publicUrl);
  if(!["https:","http:"].includes(url.protocol)||url.origin!==publicUrl||
    !/^[A-Z][A-Z0-9]{0,15}$/.test(issuePrefix)||!isAbsolute(bindingDir)||!isAbsolute(boardModule)||
    !/^[a-f0-9-]{36}$/i.test(company))throw Error("Invalid private settings");
  const resumeIssue=typeof data.resumeIssue==="string"&&/^[a-f0-9-]{36}$/i.test(data.resumeIssue)?data.resumeIssue:undefined;
  return {company:String(company),publicUrl:String(publicUrl),issuePrefix:String(issuePrefix),resumeIssue,
    importFromBot:String(data.importFromBot??""),
    bindingDir:String(bindingDir),boardModule:String(boardModule)};
}
export const alias = "private-chat";
// Memory only. Never include chat IDs, message contents, configuration or raw errors.
export const activity = {
  polls: 0, lastPoll: 0, pollStatus: 0, callbacks: 0, replies: 0,
  failure: "", lastStage: "", board: "", prompt: false,
  questionScans: 0, lastScan: 0, scanPending: 0, scanSkipped: 0, scanErrors: 0,
};
const origin = "https://api.telegram.org";
const privateMethods = new Set(["sendMessage", "sendRichMessage", "sendDocument", "editMessageText", "getChat", "sendChatAction"]);
const otherMethods = new Set(["getMe", "getUpdates", "setMyCommands", "answerCallbackQuery"]);
// Keep the menu compact on phones. /help still works when typed in chat.
const privateMenu = [
  { command: "status", description: "Overview" },
  { command: "issues", description: "Open issues" },
  { command: "agents", description: "Agent status" },
];
type Binding = { chat: string; token: string };
export function pairState(company:string,botId:string,chat:string) {
  const partition="telegram-"+createHash("sha256").update(botId+"/"+chat).digest("hex").slice(0,20);
  return (key:Parameters<PluginContext["state"]["get"]>[0])=>{
    if(key.scopeKind==="instance")return {...key,scopeKind:"company" as const,scopeId:company,namespace:partition};
    if(key.scopeKind==="company"&&key.scopeId!==company)throw Error("Wrong company for paired bot");
    return key;
  };
}
export function readBinding(): Binding {
  const cmd = [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.Security",
    "$raw=[IO.File]::ReadAllBytes((Join-Path (Get-Location).Path 'telegram.dpapi'))",
    "$plain=[Security.Cryptography.ProtectedData]::Unprotect($raw,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)",
    "[Console]::OpenStandardOutput().Write($plain,0,$plain.Length)"
  ].join("; ");
  const json=execFileSync("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    ["-NoLogo","-NoProfile","-NonInteractive","-Command",cmd],
    {cwd:settings().bindingDir,windowsHide:true,stdio:["ignore","pipe","ignore"],timeout:12000,
     env:{SystemRoot:"C:\\Windows",windir:"C:\\Windows",SystemDrive:"C:",PATH:"C:\\Windows\\System32"}});
  const data = JSON.parse(json.toString("utf8"));
  json.fill(0);
  if (!/^[1-9]\d{3,15}$/.test(String(data.chat)) || !/^\d{5,16}:[a-zA-Z0-9_-]{30,100}$/.test(data.token)) throw Error("Invalid private pairing");
  return {chat:String(data.chat),token:data.token};
}

export function privateTelegram(pair: Binding, send: typeof fetch = fetch, portal?:string): PluginContext["http"] {
  const prefix=origin+"/bot"+alias+"/";
  return {async fetch(input,init={}){
    if (!input.startsWith(prefix))throw Error("External URL blocked");
    const endpoint=new URL(input);
    const method=endpoint.pathname.slice(("/bot"+alias+"/").length);
    if(endpoint.origin!==origin||endpoint.pathname!=="/bot"+alias+"/"+method||
       (!privateMethods.has(method)&&!otherMethods.has(method))||endpoint.hash||
       (endpoint.search&&method!=="getUpdates"))throw Error("Unknown Telegram method");
    if (method==="getUpdates"){
      for(const key of endpoint.searchParams.keys())if(!["offset","timeout","allowed_updates"].includes(key))throw Error("Unexpected polling option");
    }
    const get=method==="getUpdates"||method==="getMe";
    if((init.method||"GET")!==(get?"GET":"POST"))throw Error("Wrong method");
    const form=init.body instanceof FormData?init.body:null;
    const data=typeof init.body==="string"?JSON.parse(init.body):{};
    if(method==="setMyCommands"){
      const offered = new Set(data.commands.map((c: {command: string}) => c.command));
      data.commands = privateMenu.filter(c => offered.has(c.command));
    }
    if(privateMethods.has(method)){
      const ids=form?form.getAll("chat_id"):[data.chat_id];
      if(ids.length!==1||String(ids[0])!==pair.chat||data.inline_message_id||data.business_connection_id||
          form?.has("business_connection_id")||form?.has("inline_message_id"))
        throw Error("Recipient blocked");
      if(method==="sendRichMessage" || data.rich_message || form?.has("rich_message")){
        const rich=data.rich_message;
        if(form || typeof rich?.html!=="string" || Object.keys(rich).length!==1 ||
          /<(?!\/?(?:p|b|i|code|pre|ul|li|table|tr|th|td|h3)>)/.test(rich.html))
          throw Error("Unsupported rich content");
      }
      if(data.reply_markup?.inline_keyboard){
        const rows=data.reply_markup.inline_keyboard as {text:string;url?:string;callback_data?:string}[][];
        const buttons=rows.flat().flatMap<{text:string;url?:string;callback_data?:string}>(b=>{
          if(portal&&b.url?.startsWith(portal+"/")&&new URL(b.url).href.startsWith(portal+"/"))return [{text:b.text,url:b.url}];
          return b.callback_data&&/^qc:(s|o:\d+:\d+|ask-codex)$/.test(b.callback_data)
            ?[{text:b.text,callback_data:b.callback_data}]:[];
        });
        if(portal&&!buttons.length&&rows.length)buttons.push({text:"Open in Paperclip",url:portal+"/inbox"});
        data.reply_markup.inline_keyboard=buttons.map(b=>[b]);
      }
      if(data.text)data.link_preview_options={is_disabled:true};
    }
    // Rebuild JSON after validation. Do not pass through authentication headers or redirects.
    const options: RequestInit = {method:get?"GET":"POST",redirect:"error",signal:AbortSignal.timeout(24000)};
    if(!get){
      if(form)options.body=form;
      else {options.headers={"content-type":"application/json"};options.body=JSON.stringify(data)}
    }
    try{
      const response=await send(origin+"/bot"+pair.token+"/"+method+endpoint.search,options);
      // Do not hand a Response.url containing the real token to the caller.
      const content=await response.text();
      return new Response(content.split(pair.token).join("[redacted]"),{status:response.status,headers:{"content-type":"application/json"}});
    }catch{throw Error("Telegram transport failed: "+method)}
  }};
}
