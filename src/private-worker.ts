import {definePlugin, runWorker, type PluginContext} from "@paperclipai/plugin-sdk";
import {plugin} from "./worker.js";
import {alias,settings,privateTelegram,readBinding,activity,pairState} from "./private-policy.js";
import {loadOpenCards,loadCard,getAwaitingText,saveCard,addOpenCard} from "./question-cards.js";
import {getPersistedTelegramUpdateOffset,persistTelegramUpdateOffset} from "./polling-offset.js";
import {useBoard} from "./local-board.js";
import {metricHealth} from "./telegram-metrics.js";
import {deliverAdvice} from "./private-advice.js";

const upstream=plugin.definition;
let company="", chat="", owner="", active=false;
const {company:pairedCompany,publicUrl,issuePrefix}=settings();
const privatePlugin=definePlugin({
  ...upstream,
  async setup(host){
    const pair=readBinding();
    company=pairedCompany;
    chat=pair.chat;
    const botId=pair.token.split(":")[0];
    const scoped=pairState(company,botId,chat);
    const transport=privateTelegram(pair,fetch,publicUrl+"/"+issuePrefix);
    host.data.register("private-status.read",async()=>{
      const refs=(await loadOpenCards(ctx)).filter(ref=>ref.chatId===chat);
      const cards=await Promise.all(refs.map(ref=>loadCard(ctx,ref)));
      return {...activity,...metricHealth,open:cards.length,
        actionable:cards.filter(c=>c?.boardDigest&&c.ownerUserId===owner&&c.companyId===company).length,
        awaitingText:!!(await getAwaitingText(ctx,chat))};
    });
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
          return host.state.get(scoped(key));
        },
        async set(key,value){
          if(["telegram.bot-connection.v1","telegram.board-access.v1"].includes(key.stateKey))
            throw Error("Credential storage disabled");
          return host.state.set(scoped(key),value);
        },
        delete(key){return host.state.delete(scoped(key))}
      },
      data:{...host.data,register(key,handler){
        if(key!=="board-access.read")return host.data.register(key,handler);
        host.data.register(key,async()=>({
          configured:active&&!!owner&&await useBoard({check:true,company,owner})==="connected",
          scope:"questions-only",readFailedRunIssueIds:true,source:"local",companyId:company
        }));
      }},
      actions:{register(key,handler){
        if(["send_to_telegram","send_file_to_telegram"].includes(key))host.actions.register(key,handler);
      }}
    };
    // On the original bot only, carry pending cards across the switch to company-scoped storage.
    const migrated={scopeKind:"instance" as const,stateKey:"legacy-cards-imported"};
    if(settings().importFromBot===botId && !await ctx.state.get(migrated)){
      for(const ref of await loadOpenCards(host)){
        if(ref.chatId!==chat)continue;
        const c=await loadCard(host,ref);
        if(!c?.boardDigest||c.companyId!==company||c.chatId!==chat||c.messageId!==ref.messageId)continue;
        await saveCard(ctx,ref,c);
        await addOpenCard(ctx,ref);
        await ctx.state.set({scopeKind:"instance",stateKey:"qcard_delivered_"+c.interactionId},{at:c.deliveredAt});
      }
      await persistTelegramUpdateOffset(ctx,await getPersistedTelegramUpdateOffset(host));
      await ctx.state.set(migrated,true);
    }
    await upstream.setup(ctx);
    let checking=false;
    setInterval(async()=>{
      if(!active||checking||!owner)return;
      checking=true;
      try{await deliverAdvice(ctx,chat,company,owner);}
      catch{ctx.logger.warn("Check local Codex advice delivery");}
      finally{checking=false;}
    },15000).unref();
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
