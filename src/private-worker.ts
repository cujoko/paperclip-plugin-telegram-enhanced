import {definePlugin, runWorker, type PluginContext} from "@paperclipai/plugin-sdk";
import {plugin} from "./worker.js";
import {alias,settings,privateTelegram,readBinding} from "./private-policy.js";
import {useBoard} from "./local-board.js";

const upstream=plugin.definition;
let company="", chat="", owner="", active=false;
const {company:pairedCompany,publicUrl,issuePrefix}=settings();
const privatePlugin=definePlugin({
  ...upstream,
  async setup(host){
    const pair=readBinding();
    company=pairedCompany;
    chat=pair.chat;
    const transport=privateTelegram(pair,fetch,publicUrl+"/"+issuePrefix);
    const ctx:PluginContext={
      ...host,
      http:{async fetch(url,init){
        if(!active)throw Error("Telegram is not paired with this company");
        return transport.fetch(url,init);
      }},
      // Keep secrets outside plugin state. The upstream worker only receives a placeholder.
      state:{
        ...host.state,
        async get(key){
          if(key.scopeKind==="instance"){
            if(key.stateKey==="telegram.bot-connection.v1")return active?{botToken:alias}:null;
            if(key.stateKey==="telegram.board-access.v1")return null;
            if(key.stateKey==="chat_"+chat)return active?{companyId:company}:null;
          }
          return host.state.get(key);
        },
        async set(key,value){
          if(["telegram.bot-connection.v1","telegram.board-access.v1"].includes(key.stateKey))
            throw Error("Credential storage disabled");
          return host.state.set(key,value);
        }
      },
      data:{...host.data,register(key,handler){
        if(key!=="board-access.read")return host.data.register(key,handler);
        host.data.register(key,async()=>({
          configured:active&&!!owner&&await useBoard({check:true,company,owner})==="connected",
          scope:"questions-only",source:"local",companyId:company
        }));
      }},
      actions:{register(key,handler){
        if(["send_to_telegram","send_file_to_telegram"].includes(key))host.actions.register(key,handler);
      }}
    };
    await upstream.setup(ctx);
  },
  async onConfigChanged(cfg,scope){
    if(scope?.companyId!==company)return;
    const allowed=(ids:unknown)=>Array.isArray(ids)&&ids.length===1&&ids[0]===chat;
    active=false;
    if(!allowed(cfg.allowedTelegramUserIds)||!allowed(cfg.allowedTelegramChatIds)||cfg.defaultChatId!==chat)
      throw Error("Only the paired private user and chat are allowed");
    owner=(cfg.telegramActorMappings as Record<string,string>)?.[chat];
    if(!owner||(cfg.userChatMappings as Record<string,string>)?.[owner]!==chat)
      throw Error("The paired chat must map to a single Board owner");
    active=true;
    try{
      await upstream.onConfigChanged?.({
        ...cfg,
        defaultChatId:chat,allowedTelegramUserIds:[chat],allowedTelegramChatIds:[chat],
        paperclipBaseUrl:"http://127.0.0.1:3100",paperclipPublicUrl:publicUrl,
        telegramActorMappings:{[chat]:owner}, userChatMappings:{[owner]:chat},
        telegramBotTokenRef:"",paperclipBoardApiTokenRef:"",transcriptionApiKeyRef:"",
        cfAccessClientIdRef:"",cfAccessClientSecretRef:"",briefAgentChatIds:[],briefAgentId:"",
        fileRoutes:[],opsRoutes:[],topicRouting:false,createTasksFromMessages:false,enableInbound:false,
        approvalsChatId:"",errorsChatId:"",escalationChatId:"",digestChatId:""
      },scope);
    }catch(error){active=false;throw error}
  }
});
runWorker(privatePlugin,import.meta.url);
