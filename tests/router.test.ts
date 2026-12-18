import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {validateConfig, splitModel, parseSelection, classify, decide, makeState, orderedCandidates, HANDOFF, handoffMarker, type State, type RouteMessage} from "../router.ts";
const example=JSON.parse(readFileSync(new URL("../config.json",import.meta.url),"utf8"));
const cfg=validateConfig(example), p=cfg.profiles.mixed;
const user=(content:string):RouteMessage=>({role:"user",content});
const assistant:RouteMessage={role:"assistant"};
const handoff=(role:string,isError=false):RouteMessage=>({role:"toolResult",toolName:HANDOFF,content:[{type:"text",text:handoffMarker(role)+"\nreason"}],isError});
const state=(role="plan",handoffs=0):State=>makeState("mixed",{role,handoffs,reason:"test"},p.roles[role][0]);

test("sample config and exact provider/model IDs",()=>{
  assert.deepEqual(splitModel("openrouter/org/model"),["openrouter","org/model"]);
  assert.equal(cfg.profiles.glm.roles.implement[0].model,"zai-coding-cn/glm-5.3-flash");
  for(const x of ["model","/id","p/","p/m space","model-router/mixed"])assert.throws(()=>splitModel(x));
});
test("configuration errors are explicit",()=>{
  const mutate=(fn:(x:any)=>void)=>{const x=structuredClone(example);fn(x);assert.throws(()=>validateConfig(x));};
  mutate(x=>x.version=2);mutate(x=>x.profiles.mixed.defaultRole="missing");
  mutate(x=>x.profiles.mixed.roles.plan=[]);
  mutate(x=>x.profiles.mixed.roles.plan[0].thinkingLevel="bad");
  mutate(x=>x.profiles.mixed.rules[0].pattern="[");
  mutate(x=>x.profiles.mixed.maxHandoffs=-1);
  mutate(x=>x.profiles.mixed.skills.tdd="absent");
  mutate(x=>x.profiles["bad--name"]=x.profiles.glm);
});
test("selectable profiles and role locks",()=>{
  assert.deepEqual(parseSelection(cfg,"mixed"),{profile:"mixed",role:undefined});
  assert.deepEqual(parseSelection(cfg,"mixed--review"),{profile:"mixed",role:"review"});
  assert.equal(parseSelection(cfg,"mixed--bad"),undefined);
  assert.equal(parseSelection(cfg,"constructor"),undefined);
});
test("explicit user role beats skill and rules",()=>{
  assert.equal(classify(p,"[route:review] 使用 implement skill 完成06票").role,"review");
  assert.equal(classify(p,'<skill name="implement" location="/a/SKILL.md">\nreview instructions\n</skill>\n\n[route:plan] check design').role,"plan");
  assert.throws(()=>classify(p,"[route:missing] task"),/Unknown/);
});
test("explicit skills incl. expanded Pi 1.10.0 format",()=>{
  assert.equal(classify(p,"/skill:implement 06 号票").role,"implement");
  assert.equal(classify(p,"请使用 implement skill 完成06票").role,"implement");
  assert.equal(classify(p,"使用 `tdd` 技能完成测试").role,"implement");
  assert.equal(classify(p,'<skill name="implement" location="/a/SKILL.md">\nReview, /skill:diagnose, plan\n</skill>\n\n票 06').role,"implement");
  assert.equal(classify(p,'<skill name="grill-me" location="/a/SKILL.md">\nImplement code now\n</skill>').role,"plan");
  assert.equal(classify(p,"解释 implement skill 的工作原理").role,"plan");
  assert.equal(classify(p,"use implementation skill").role,"plan");
});
test("ordered keyword rules, safe unknown default and genuine follow-ups",()=>{
  assert.equal(classify(p,"修复一处 CSS 问题").role,"implement");
  assert.equal(classify(p,"完成 06 号票").role,"implement");
  assert.equal(classify(p,"审查代码").role,"review");
  assert.equal(classify(p,"如何实现游戏?").role,"plan");
  assert.equal(classify(p,"继续",state("implement")).role,"implement");
  assert.equal(classify(p,"确认。",state("review")).role,"review");
  assert.equal(classify(p,"继续分析架构",state("implement")).role,"plan");
});
test("new user message resets budget and chooses explicit role",()=>{
  const d=decide("mixed",p,{reason:"user",state:state("implement",3),messages:[user("/skill:diagnose")]});
  assert.equal(d.role,"plan");assert.equal(d.handoffs,0);
});
test("same-phase continuation and retry are sticky",()=>{
  const s=state("implement");
  for(const reason of ["continuation","retry"] as const){
    const d=decide("mixed",p,{reason,state:s,messages:[user("task"),assistant]});
    assert.equal(d.role,"implement");assert.equal(d.sticky,s.model);
  }
});
test("phase handoff works even with earlier user and assistant messages",()=>{
  const d=decide("mixed",p,{reason:"continuation",state:state(),messages:[user("task"),assistant,handoff("implement")]});
  assert.equal(d.role,"implement");assert.equal(d.handoffs,1);
  const d2=decide("mixed",p,{reason:"continuation",state:state("implement",1),messages:[user("task"),assistant,handoff("review")]});
  assert.equal(d2.role,"review");assert.equal(d2.handoffs,2);
});
test("no reprocessing handoff on retry, same target, stale result or failed tool",()=>{
  for(const [reason,messages] of [
    ["retry",[assistant,handoff("review")]],
    ["continuation",[assistant,handoff("plan")]],
    ["continuation",[assistant,handoff("review"),assistant]],
    ["continuation",[assistant,handoff("review",true)]],
    ["continuation",[assistant,{...handoff("review"),toolName:"read"}]],
    ["continuation",[assistant,handoff("review"),handoff("implement")]],
    ["continuation",[assistant,handoff("nonexistent")]],
  ] as const){
    assert.equal(decide("mixed",p,{reason,state:state(),messages}).role,"plan");
  }
});
test("budget, user steering, direct and manual lock override handoffs",()=>{
  const req={reason:"continuation" as const,state:state("plan",p.maxHandoffs),messages:[assistant,handoff("implement")]};
  assert.equal(decide("mixed",p,req).role,"plan");
  assert.equal(decide("mixed",p,req,"review").role,"review");
  assert.equal(decide("mixed",p,{...req,reason:"direct"}).role,"implement");
  assert.equal(decide("mixed",p,{...req,reason:"user",messages:[assistant,handoff("implement"),user("[route:review] stop and review")]}).role,"review");
});
test("invalid or differently configured branch state is not reused",()=>{
  const invalid={...state("implement"),model:"unconfigured/model"};
  assert.equal(decide("mixed",p,{reason:"continuation",state:invalid,messages:[user("task")]}).role,"plan");
  assert.equal(decide("glm",cfg.profiles.glm,{reason:"continuation",state:state("implement"),messages:[user("task")]}).role,"plan");
});
test("only configured candidates, stickiness, and stable state identity",()=>{
  const x=structuredClone(p);
  x.roles.plan.push({model:"local/custom",thinkingLevel:"off"});
  const d={role:"plan",handoffs:1,reason:"same",sticky:"local/custom"};
  assert.deepEqual(orderedCandidates(x,d).map(c=>c.model),["local/custom",p.roles.plan[0].model]);
  const s=makeState("mixed",d,x.roles.plan[1]);
  assert.equal(makeState("mixed",d,x.roles.plan[1],s),s);
});
test("unrelated role names and nested model IDs are supported",()=>{
  const x=validateConfig({version:1,profiles:{custom:{roles:{research:[{model:"proxy/org/any-model",thinkingLevel:"max"}]},defaultRole:"research"}}});
  assert.equal(classify(x.profiles.custom,"anything").role,"research");
});
