import type { ExtensionAPI, ExtensionContext, ModelRouteRequest } from "@earendil-works/pi-coding-agent";
import type { Model, Api } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PROVIDER, HANDOFF, validateConfig, splitModel, decide, orderedCandidates, makeState,
  parseSelection, validState, handoffMarker, type Config, type Profile, type State, type Candidate,
  type Decision } from "./router.ts";

const CONFIG_PATH = fileURLToPath(new URL("./config.json", import.meta.url));
const STATUS = "model-router";
const STATE_ENTRY = "pi.virtual-model-state";
const ref = (m: {provider:string; id:string}) => m.provider+"/"+m.id;
const physical = (m: {api:string}) => m.api !== "pi-virtual";
const selection = (ctx:ExtensionContext,config:Config) =>
  ctx.model?.provider===PROVIDER && !physical(ctx.model) ? parseSelection(config,ctx.model.id) : undefined;
function branchState(ctx:ExtensionContext, config:Config):State|undefined {
  const sel=selection(ctx,config);
  if(!sel) return;
  for(const entry of [...ctx.sessionManager.getBranch()].reverse()){
    if(entry.type==="custom" && entry.customType===STATE_ENTRY){
      const data=entry.data as {provider?:string; modelId?:string; state?:unknown}|undefined;
      if(data?.provider===PROVIDER && data.modelId===ctx.model?.id)
        return validState(sel.profile,config.profiles[sel.profile],data.state);
    }
  }
}

function eligible(ctx:ExtensionContext, candidate:Candidate): {model?:Model<Api>; issue?:string} {
  const [provider,id]=splitModel(candidate.model);
  const m=ctx.modelRegistry.find(provider,id);
  if(!m) return {issue:"not in catalog"};
  if(!physical(m)) return {issue:"virtual model not permitted"};
  if(!ctx.modelRegistry.hasConfiguredAuth(m)) return {issue:"authentication not configured"};
  // Scoped model list in Pi is a selection convenience, not an auth boundary.
  // It commonly contains only the virtual model; its physical targets are configured explicitly.
  return {model:m};
}
function resolve(ctx:ExtensionContext,p:Profile,d:Decision):{model:Model<Api>;candidate:Candidate} {
  const issues:string[]=[];
  for(const c of orderedCandidates(p,d)){
    const r=eligible(ctx,c);
    if(r.model) return {model:r.model,candidate:c};
    issues.push(c.model+" ("+r.issue+")");
  }
  throw new Error("[model-router] No available model for role '"+d.role+"': "+issues.join("; ")+
    ". Check /route doctor, /login and config.json. No unconfigured fallback used.");
}

function statusLine(ctx:ExtensionContext,sel:{profile:string;role?:string},state?:State){
  if(ctx.mode==="tui") ctx.ui.setStatus(STATUS,
    "route:"+sel.profile+(sel.role?" [locked]":"")+(state?" | "+state.role+" → "+state.model+":"+state.thinkingLevel:""));
}
function result(text:string, isError=false) {
  return {content:[{type:"text" as const,text}],details:{},isError};
}
function stats(ctx:ExtensionContext):string {
  const counts=new Map<string,{responses:number;errors:number;input:number;output:number;cacheRead:number;cacheWrite:number;totalTokens:number;cost:number}>();
  for(const entry of ctx.sessionManager.getBranch()){
    if(entry.type!=="message" || entry.message.role!=="assistant") continue;
    const m=entry.message;
    const name=m.provider+"/"+m.model;
    const row=counts.get(name)??{responses:0,errors:0,input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:0};
    row.responses++;
    if(m.stopReason==="error"||m.stopReason==="aborted")row.errors++;
    for(const k of ["input","output","cacheRead","cacheWrite","totalTokens"] as const) row[k]+=m.usage?.[k]??0;
    row.cost+=m.usage?.cost.total??0;
    counts.set(name,row);
  }
  return ["Current branch: persisted assistant records (including manual selections). Catalog cost estimates, not subscription usage.",
    ...[...counts].map(([k,v])=>k+": records="+v.responses+", error/aborted="+v.errors+", input="+v.input+", output="+v.output+
      ", cacheRead="+v.cacheRead+", cacheWrite="+v.cacheWrite+", totalTokens="+v.totalTokens+", estimated USD="+v.cost.toFixed(4)),
    ...(counts.size?[]:["No assistant messages yet."])].join("\n");
}

export default function modelRouter(pi:ExtensionAPI) {
  if(typeof pi.registerVirtualModel !== "function") throw new Error("pi-model-router requires Pi Virtual Models (tested on 1.10.0).");
  let config:Config;
  try {config=validateConfig(JSON.parse(readFileSync(CONFIG_PATH,"utf8")));}
  catch(e){throw new Error("[model-router] Invalid "+CONFIG_PATH+": "+String(e));}
  // Routes are defined only for explicit selectable entries. Never hijack a physical model.
  for(const [name,p] of Object.entries(config.profiles)) {
    for(const role of [undefined,...Object.keys(p.roles)] as (string|undefined)[]) {
      pi.registerVirtualModel<State>({
        provider:PROVIDER,
        id:role?name+"--"+role:name,
        name:"Model Router: "+name+(role?" / "+role+" (locked)":" (auto)"),
        thinkingLevels:["off"], // physical reasoning levels come from candidate config
        route(request:ModelRouteRequest<State>,ctx:ExtensionContext){
          const d=decide(name,p,request,role);
          const {model,candidate}=resolve(ctx,p,d);
          if(request.reason==="direct") return {model,thinkingLevel:candidate.thinkingLevel};
          const state=makeState(name,d,candidate,request.state);
          const next={profile:name,role};
          statusLine(ctx,next,state);
          if(ctx.hasUI && (state!==request.state) && (!request.state || request.state.model!==state.model || request.state.role!==state.role)) {
            ctx.ui.notify("[route] "+state.role+" → "+state.model+":"+state.thinkingLevel+" ("+state.reason+")","info");
          }
          // Pi clamps thinking to actual model capabilities; stored thinking is the requested level.
          return {model,thinkingLevel:candidate.thinkingLevel,state};
        }
      });
    }
  }

  pi.registerTool({
    name:HANDOFF,
    label:"Model router handoff",
    description:"Change the role for the NEXT model request, without ending the task. Only during a model-router auto profile. Handoff must be the sole tool call in that assistant response; use after a phase is complete or a blocked task needs stronger reasoning. Never use to bypass user approval or choose arbitrary providers.",
    parameters:Type.Object({role:Type.String({minLength:1,maxLength:48}),reason:Type.String({minLength:1,maxLength:500})},{additionalProperties:false}),
    executionMode:"sequential",
    async execute(toolCallId,params,signal,_update,ctx){
      if(signal?.aborted) return result("Handoff rejected: run aborted.",true);
      const sel=selection(ctx,config);
      if(!sel) return result("Handoff unavailable: select a model-router auto profile.",true);
      if(sel.role) return result("Handoff rejected: user locked role "+sel.role+".",true);
      const latestAssistant=[...ctx.sessionManager.getBranch()].reverse().find(e=>e.type==="message" && e.message.role==="assistant");
      if(latestAssistant?.type==="message" && latestAssistant.message.role==="assistant"){
        const calls=latestAssistant.message.content.filter(b=>b.type==="toolCall");
        if(calls.length!==1 || calls[0].id!==toolCallId || calls[0].name!==HANDOFF)
          return result("Handoff rejected: call it directly as the sole tool call in an assistant response.",true);
      } else return result("Handoff rejected: direct assistant tool call not found.",true);
      const p=config.profiles[sel.profile], old=branchState(ctx,config);
      if(!old) return result("Handoff unavailable: route state missing.",true);
      if(!Object.hasOwn(p.roles,params.role)) return result("Unknown role: "+params.role+". Available: "+Object.keys(p.roles).join(", "),true);
      if(old.role===params.role) return result("Already using role "+old.role+"; continue without handoff.",true);
      if(old.handoffs>=p.maxHandoffs) return result("Handoff limit reached ("+p.maxHandoffs+"). Continue safely or ask the user.",true);
      let target:string;
      try {target=ref(resolve(ctx,p,{role:params.role,handoffs:old.handoffs+1,reason:"handoff"}).model);}
      catch(e){return result("Handoff rejected: "+String(e),true);}
      return result(handoffMarker(params.role)+"\nAccepted for next model request: "+params.role+" ("+target+"). Reason: "+params.reason+
        "\nContinue the existing task in this same conversation. Respect all existing approvals and acceptance criteria.");
    }
  });

  pi.registerTool({
    name:"model_router_status",
    label:"Model router status",
    description:"Report the current virtual profile, branch phase, configured roles and switch budget. Use when unsure which role is active.",
    parameters:Type.Object({}),
    async execute(_id,_args,_signal,_update,ctx){
      const sel=selection(ctx,config);
      if(!sel)return result("Routing inactive; selected physical model: "+(ctx.model?ref(ctx.model):"none"));
      const p=config.profiles[sel.profile],s=branchState(ctx,config);
      return result(JSON.stringify({profile:sel.profile,lockedRole:sel.role??null,role:s?.role??null,
        requestedModel:s?.model??null,requestedThinking:s?.thinkingLevel??null,reason:s?.reason??null,
        handoffs:s?.handoffs??0,maxHandoffs:p.maxHandoffs,roles:Object.keys(p.roles),roleInstructions:p.roleInstructions,reviewAfterImplement:p.reviewAfterImplement}));
    }
  });

  pi.on("before_agent_start",(event,ctx)=>{
    const sel=selection(ctx,config);
    if(!sel)return;
    const p=config.profiles[sel.profile];
    const guidance=[
      "## Model router workflow",
      "The user selected model-router/"+ctx.model!.id+". Available roles: "+Object.keys(p.roles).join(", ")+".",
      "The router handles initial role selection (explicit user role, Skill, configured task pattern, default). Use model_router_status if unsure.",
      "Skill and project rules, scope, human approval, tests and commit requirements take precedence over the routing workflow. Switching roles is never approval to proceed.",
      ...Object.entries(p.roleInstructions).map(([r,description])=>"Role "+r+": "+description),
      ...p.workflow.map(instruction=>"Configured workflow: "+instruction),
      sel.role?"The user locked this role. Do not attempt a handoff.": [
        "Use "+HANDOFF+"(role, reason) as the sole tool call of a response when a real phase boundary has been reached. It selects the next request's role; the conversation continues. Do not stop solely because a handoff was accepted.",
        "When roles exist: plan = requirements, design, tough diagnostics; implement = approved implementation, tests and routine fixes; review = independent-style critical review of existing changes (same agent/context, not a separate agent). Other roles follow their configured names and user instructions.",
        "For a design-and-build request, when a plan is explicit and sufficiently approved, hand off to implement BEFORE editing. For planning-only or review-only requests, do not start implementation.",
        "When routine implementation is blocked by complex design conflicts or repeated genuine failed fixes, hand off to plan, then return to implement when resolved.",
        p.reviewAfterImplement && Object.hasOwn(p.roles,"review")?"For substantive coding work, after implementation and required tests, hand off to review BEFORE final reporting/commit if the task and Skill permit. If defects are found, return to implement only when the user authorized fixes. Do not force handoffs for trivial edits or when approvals remain pending.":"Only hand off to review when requested or genuinely needed for a high-risk change.",
        "Avoid ping-pong switching. A maximum of "+p.maxHandoffs+" handoffs per user request is allowed. Never invent a completed review or bypass a failed handoff."
      ].join("\n")
    ].join("\n");
    return {systemPrompt:event.systemPrompt+"\n\n"+guidance};
  });

  const refresh=(ctx:ExtensionContext)=>{
    const sel=selection(ctx,config);
    if(sel)statusLine(ctx,sel,branchState(ctx,config));
    else if(ctx.mode==="tui")ctx.ui.setStatus(STATUS,undefined);
  };
  pi.on("session_start",(_event,ctx)=>refresh(ctx));
  pi.on("session_tree",(_event,ctx)=>refresh(ctx));
  pi.on("model_select",(_event,ctx)=>refresh(ctx));

  pi.registerCommand("route",{
    description:"Model Router: profiles, use, auto, lock, off, doctor, models, status, stats",
    async handler(args,ctx){
      const [cmd="status",...parts]=args.trim().split(/\s+/).filter(Boolean);
      const sel=selection(ctx,config);
      const say=(s:string,kind:"info"|"warning"|"error"="info") => ctx.ui.notify(s,kind);
      const choose=async(id:string)=>{
        if(!ctx.isIdle()){say("Wait for the current task to finish before changing selection.","warning");return;}
        const model=ctx.modelRegistry.find(PROVIDER,id);
        if(!model || !await pi.setModel(model)){say("Could not select "+PROVIDER+"/"+id,"error");return;}
        refresh(ctx); say("Selected "+PROVIDER+"/"+id);
      };
      if(cmd==="profiles"){
        say(Object.entries(config.profiles).map(([n,p])=>n+": "+Object.keys(p.roles).join(", ")).join("\n"));return;
      }
      if(cmd==="models"){
        const rows=ctx.modelRegistry.getAvailable().filter(physical).map(ref).filter(x=>!parts.length||x.toLowerCase().includes(parts.join(" ").toLowerCase())).sort();
        say(rows.join("\n")||"No authenticated physical models match. Use /login.");return;
      }
      if(cmd==="use"){
        const [profile,role]=parts;
        if(!profile||parts.length>2||!parseSelection(config,role?profile+"--"+role:profile)){say("Usage: /route use <profile> [role]; /route profiles","error");return;}
        await choose(role?profile+"--"+role:profile);return;
      }
      if(cmd==="auto"||cmd==="lock"){
        if(!sel){say("Select a profile first: /route use <profile>","warning");return;}
        if(cmd==="auto"){if(parts.length){say("Usage: /route auto","error");return;}await choose(sel.profile);return;}
        if(parts.length!==1||!Object.hasOwn(config.profiles[sel.profile].roles,parts[0])){say("Usage: /route lock <role>","error");return;}
        await choose(sel.profile+"--"+parts[0]);return;
      }
      if(cmd==="off"){
        const target=parts.join(" ");
        if(!target){say("Use /model to select any physical model, or /route off <provider/model>.");return;}
        if(!ctx.isIdle()){say("Wait for current task to finish.","warning");return;}
        try{
          const [provider,id]=splitModel(target),m=ctx.modelRegistry.find(provider,id);
          if(!m||!physical(m)||!ctx.modelRegistry.hasConfiguredAuth(m)||!await pi.setModel(m)){say("Physical model unavailable: "+target,"error");return;}
          refresh(ctx);say("Routing off. Selected "+target);
        }catch(e){say(String(e),"error");}
        return;
      }
      if(cmd==="doctor"){
        const names=parts.length?[parts[0]]:Object.keys(config.profiles);
        const lines=["Config: "+CONFIG_PATH];
        let missing=0;
        for(const n of names) {
          const p=config.profiles[n];
          if(!p){say("Unknown profile: "+n,"error");return;}
          for(const [r,candidates] of Object.entries(p.roles)){
            let available=0;
            for(const c of candidates){
              const check=eligible(ctx,c);if(check.model)available++;
              lines.push(n+"/"+r+": "+c.model+":"+c.thinkingLevel+" — "+(check.model?"OK (catalog/auth configured)":check.issue));
            }
            if(!available)missing++;
          }
        }
        lines.push(missing?missing+" role(s) are unavailable.":"All checked roles have an eligible candidate.");
        say(lines.join("\n"),missing?"warning":"info");return;
      }
      if(cmd==="stats"){say(stats(ctx));return;}
      if(cmd==="status"){
        const s=branchState(ctx,config);
        say(sel?JSON.stringify({config:CONFIG_PATH,selected:ref(ctx.model!),...sel,state:s??null},null,2):
          "Routing inactive. Selected: "+(ctx.model?ref(ctx.model):"none")+". /route use <profile>");return;
      }
      say("Usage: /route profiles | use <profile> [role] | auto | lock <role> | off [provider/model] | doctor [profile] | models [filter] | status | stats","warning");
    }
  });
}
