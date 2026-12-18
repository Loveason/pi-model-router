import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,copyFileSync,writeFileSync,readFileSync,rmSync,readdirSync} from "node:fs";
import {join,dirname,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {tmpdir} from "node:os";
import {spawnSync,spawn} from "node:child_process";
import {createInterface} from "node:readline";
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const cli=join(root,"node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");
const temp=mkdtempSync(join(tmpdir(),"pi-router-integration-"));
const agent=join(temp,"agent"), work=join(temp,"project"), ext=join(agent,"extensions/pi-model-router");
mkdirSync(ext,{recursive:true});mkdirSync(work);
for(const f of ["index.ts","router.ts"]) copyFileSync(join(root,f),join(ext,f));
copyFileSync(join(root,"tests/mock-provider.ts"),join(agent,"extensions/mock-provider.ts"));
const config=JSON.parse(readFileSync(join(root,"config.json"),"utf8"));
const profile=config.profiles.mixed;
profile.roles={
  plan:[{model:"test-gpt/strong",thinkingLevel:"high"}],
  implement:[{model:"missing/first",thinkingLevel:"low"},{model:"test-glm/flash",thinkingLevel:"low"}],
  review:[{model:"test-gpt/review",thinkingLevel:"high"}],
  unavailable:[{model:"missing/only",thinkingLevel:"off"}]
};
config.profiles={mixed:profile};
writeFileSync(join(ext,"config.json"),JSON.stringify(config));
const skillDir=join(agent,"skills/implement");mkdirSync(skillDir,{recursive:true});
writeFileSync(join(skillDir,"SKILL.md"),"---\nname: implement\ndescription: Implement approved tasks\n---\nPerform the requested task.\n");
writeFileSync(join(agent,"settings.json"),JSON.stringify({enableAnalytics:false,quietStartup:true,compaction:{enabled:false}}));
// Prevent use of inherited real API credentials. Only the test provider has credentials.
const env={...process.env,PI_OFFLINE:"1",PI_CODING_AGENT_DIR:agent,NO_PROXY:"*",no_proxy:"*"};
for(const k of Object.keys(env))if(/(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|BEARER_TOKEN|_OAUTH_TOKEN|_API_TOKEN)$/i.test(k))delete env[k];
function run(model,prompt,{session,noSession=true}={}){
  const args=[cli,"--agent-dir",agent,"--offline","--no-mcp","--no-approve","--no-context-files","--no-builtin-tools","--mode","json","-p"];
  if(model)args.push("--model",model);
  if(noSession)args.push("--no-session"); else if(session)args.push("--session",session);
  args.push(prompt);
  const child=spawnSync(process.execPath,args,{cwd:work,env,encoding:"utf8",timeout:30000,maxBuffer:8*1024*1024});
  if(child.error)throw child.error;
  const events=child.stdout.split("\n").flatMap(s=>{try{return[JSON.parse(s)]}catch{return[]}});
  const ends=events.filter(e=>e.type==="message_end"&&e.message?.role==="assistant").map(e=>e.message);
  const toolEnds=events.filter(e=>e.type==="tool_execution_end");
  return {code:child.status,stderr:child.stderr,stdout:child.stdout,ends,toolEnds,models:ends.map(m=>m.provider+"/"+m.model)};
}
function check(label,actual,expected){
  try{assert.deepEqual(actual.models,expected);assert.equal(actual.code,0,actual.stderr);assert.ok(actual.ends.every(e=>e.stopReason!=="error"),actual.stdout);console.log("PASS",label);}
  catch(e){console.error(actual.stdout.slice(-12000),actual.stderr);throw e;}
}
async function testRpc(){
  const proc=spawn(process.execPath,[cli,"--agent-dir",agent,"--offline","--no-mcp","--no-approve","--no-context-files","--no-session","--mode","rpc","--model","test-gpt/strong"],{cwd:work,env,stdio:["pipe","pipe","pipe"]});
  const records=[];const pending=new Map();let id=0;let stderr="";
  proc.stderr.on("data",x=>stderr+=x);
  const rl=createInterface({input:proc.stdout});rl.on("line",line=>{
    try{const r=JSON.parse(line);records.push(r);if(r.type==="response"&&pending.has(r.id)){pending.get(r.id)(r);pending.delete(r.id);}}catch{}
  });
  const ask=(type,extra={})=>new Promise((res,rej)=>{
    const requestId=String(++id);const timer=setTimeout(()=>rej(new Error("RPC timeout: "+type+" "+stderr)),10000);
    pending.set(requestId,r=>{clearTimeout(timer);r.success?res(r):rej(new Error(JSON.stringify(r)));});
    proc.stdin.write(JSON.stringify({id:requestId,type,...extra})+"\n");
  });
  const cmd=message=>ask("prompt",{message});
  const selected=async()=>{const {data}=await ask("get_state");return data.model.provider+"/"+data.model.id;};
  try{
    assert.equal(await selected(),"test-gpt/strong");
    await cmd("/route use mixed");assert.equal(await selected(),"model-router/mixed");
    await cmd("/route lock review");assert.equal(await selected(),"model-router/mixed--review");
    await cmd("/route auto");assert.equal(await selected(),"model-router/mixed");
    await cmd("/route doctor mixed");assert.ok(records.some(r=>r.method==="notify"&&r.message.includes("unavailable")));
    await cmd("/route models test-glm");assert.ok(records.some(r=>r.method==="notify"&&r.message==="test-glm/flash"));
    await cmd("/route status");assert.ok(records.some(r=>r.method==="notify"&&r.message.includes('"selected": "model-router/mixed"')));
    await cmd("/route stats");assert.ok(records.some(r=>r.method==="notify"&&r.message.includes("No assistant messages yet")));
    await cmd("/route off test-gpt/strong");assert.equal(await selected(),"test-gpt/strong");
    console.log("PASS real Pi RPC command selection, lock, auto, off, doctor, models, status and stats");
  }finally {rl.close();const exit=new Promise(res=>proc.once("exit",res));proc.stdin.end();proc.kill();await exit;}
}
try{
  const auto="model-router/mixed";
  const a=run(auto,"[route:plan] SCENARIO_HANDOFF");
  check("actual Pi 1.10.0: cross-provider three-phase handoff",a,["test-gpt/strong","test-glm/flash","test-gpt/review"]);
  assert.equal(a.toolEnds.filter(e=>e.toolName==="model_router_handoff"&&!e.isError).length,2);
  const b=run(auto,"/skill:implement SCENARIO_STICKY");
  check("expanded skill + sticky continuation + configured fallback",b,["test-glm/flash","test-glm/flash"]);
  const c=run(auto+"--implement","SCENARIO_LOCK");
  check("manual role lock",c,["test-glm/flash","test-glm/flash"]);
  assert.ok(c.toolEnds.some(e=>e.toolName==="model_router_handoff"&&e.isError));
  const d=run("test-gpt/strong","SCENARIO_LOCK");
  check("physical /model equivalent bypass",d,["test-gpt/strong","test-gpt/strong"]);
  assert.ok(d.toolEnds.some(e=>e.toolName==="model_router_handoff"&&e.isError));
  const multi=run(auto,"[route:plan] SCENARIO_MULTI");
  check("handoff batched with another tool is rejected",multi,["test-gpt/strong","test-gpt/strong"]);
  assert.ok(multi.toolEnds.some(e=>e.toolName==="model_router_handoff"&&e.isError));
  const e=run(auto,"[route:unavailable] task");
  assert.ok(!e.models.some(m=>m.startsWith("test-")),e.stdout);
  assert.ok(e.stdout.includes("No available model")||e.stderr.includes("No available model"),e.stdout+e.stderr);
  console.log("PASS unavailable role fails closed");
  // Persisted session is discovered as a real session JSONL; reopen it without --model and follow phase.
  const f=run(auto,"[route:implement] begin",{noSession:false});
  check("persisted session first turn",f,["test-glm/flash"]);
  function walk(dir){return readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(join(dir,e.name)):[join(dir,e.name)]);}
  const sessions=walk(agent).filter(f=>f.endsWith(".jsonl") && readFileSync(f,"utf8").includes("pi.virtual-model-state"));
  assert.equal(sessions.length,1,JSON.stringify(sessions));
  const g=run(undefined,"继续",{noSession:false,session:sessions[0]});
  check("native session resume keeps virtual selection and phase",g,["test-glm/flash"]);
  await testRpc();
  console.log("All integration scenarios passed (no external API).");
} finally{rmSync(temp,{recursive:true,force:true});}
