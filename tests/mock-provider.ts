// Test-only: scripted providers, no network and no real credentials.
import type {ExtensionAPI} from "@earendil-works/pi-coding-agent";
import {createAssistantMessageEventStream,type AssistantMessage,type Model,type Api,type TranscriptContext} from "@earendil-works/pi-ai";
function stream(model:Model<Api>,context:TranscriptContext){
  const s=createAssistantMessageEventStream();
  const msgs=context.messages;
  const at=msgs.findLastIndex(m=>m.role==="user");
  const last=msgs[at];
  const user=last?.role==="user"?(typeof last.content==="string"?last.content:last.content.filter(b=>b.type==="text").map(b=>b.text).join("\n")):"";
  const count=msgs.slice(at+1).filter(m=>m.role==="assistant").length;
  const msg:AssistantMessage={role:"assistant",content:[],api:model.api,provider:model.provider,model:model.id,
    usage:{input:5,output:2,cacheRead:0,cacheWrite:0,totalTokens:7,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},
    stopReason:"stop",timestamp:Date.now()};
  let role:string|undefined;
  if(user.includes("SCENARIO_HANDOFF")){
    if(count===0)role="implement";
    if(count===1)role="review";
  }
  if(user.includes("SCENARIO_LOCK")&&count===0)role="review";
  if(user.includes("SCENARIO_MULTI")&&count===0){
    msg.content=[{type:"toolCall",id:"multi_a",name:"model_router_handoff",arguments:{role:"implement",reason:"multi"}},
      {type:"toolCall",id:"multi_b",name:"model_router_status",arguments:{}}];
    msg.stopReason="toolUse";
  }else if(role){
    msg.content=[{type:"toolCall",id:"call_"+count,name:"model_router_handoff",arguments:{role,reason:"scripted phase transition"}}];
    msg.stopReason="toolUse";
  }else if(user.includes("SCENARIO_STICKY")&&count===0){
    msg.content=[{type:"toolCall",id:"status_0",name:"model_router_status",arguments:{}}];msg.stopReason="toolUse";
  } else msg.content=[{type:"text",text:"MOCK "+model.provider+"/"+model.id}];
  queueMicrotask(()=>{s.push({type:"start",partial:msg});s.push({type:"done",reason:msg.stopReason as "stop"|"toolUse",message:msg});s.end();});
  return s;
}
export default function(pi:ExtensionAPI){
  for(const [provider,ids] of [["test-gpt",["strong","review"]],["test-glm",["flash"]]] as const){
    pi.registerProvider(provider,{baseUrl:"http://127.0.0.1:1",apiKey:"test-only",api:provider+"-scripted",streamSimple:stream,
      models:ids.map(id=>({id,name:id,reasoning:true,input:["text"],contextWindow:100_000,maxTokens:8192,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}}))});
  }
}
