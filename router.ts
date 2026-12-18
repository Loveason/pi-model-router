// Pure configuration and routing rules; no network, credentials, or Pi process state.
export const PROVIDER = "model-router";
export const HANDOFF = "model_router_handoff";
export const LEVELS = ["off", "low", "medium", "high", "xhigh", "minimal", "max"] as const;
export type Level = typeof LEVELS[number];
export interface Candidate { model: string; thinkingLevel: Level }
export interface Rule { pattern: string; role: string }
export interface Profile {
  roles: Record<string, Candidate[]>;
  defaultRole: string;
  directRole: string;
  skills: Record<string, string>;
  rules: Rule[];
  maxHandoffs: number;
  reviewAfterImplement: boolean;
  roleInstructions: Record<string,string>;
  workflow: string[];
}
export interface Config { version: 1; profiles: Record<string, Profile> }
export interface State {
  version: 1;
  profile: string;
  role: string;
  model: string;
  thinkingLevel: Level;
  handoffs: number;
  reason: string;
}
export interface Decision { role: string; handoffs: number; reason: string; sticky?: string }
type TextBlock = {type?: string; text?: string};
export type RouteMessage = {role: string; content?: string | readonly TextBlock[]; toolName?: string; isError?: boolean};
export type Request = {reason: "user"|"continuation"|"retry"|"direct"; state?: unknown; messages: readonly RouteMessage[]};
type Obj = Record<string, unknown>;

function object(value: unknown, path: string): Obj {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(path + " must be an object");
  return value as Obj;
}
function str(value: unknown, path: string): string {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) throw new Error(path + " must be a non-empty trimmed string");
  return value;
}
function key(value: unknown, path: string): string {
  const s = str(value, path);
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(s) || ["constructor", "prototype"].includes(s) || s.length > 48) throw new Error(path + " must use lowercase letters/digits/single hyphens (max 48)");
  return s;
}
export function splitModel(ref: string): [string, string] {
  const slash = ref.indexOf("/");
  if (slash <= 0 || slash === ref.length-1 || /\s/.test(ref)) throw new Error("Expected exact provider/model ID: " + ref);
  const provider = ref.slice(0,slash), id = ref.slice(slash+1);
  if (provider === PROVIDER) throw new Error("Router cannot target its own virtual models: " + ref);
  return [provider,id];
}
const own = (obj: object, name: string): boolean => Object.hasOwn(obj, name);
export function validateConfig(raw: unknown): Config {
  const root = object(raw,"config");
  if (root.version !== 1) throw new Error("config.version must be 1");
  const profiles: Record<string,Profile> = Object.create(null);
  for (const [name,value] of Object.entries(object(root.profiles,"profiles"))) {
    key(name,"profile name");
    const p = object(value,name);
    const roles: Record<string,Candidate[]> = Object.create(null);
    for (const [role,rawCandidates] of Object.entries(object(p.roles,name+".roles"))) {
      key(role,"role name");
      if (!Array.isArray(rawCandidates) || !rawCandidates.length) throw new Error(name+"."+role+" needs at least one candidate");
      const models = new Set<string>();
      roles[role] = rawCandidates.map((v,i) => {
        const x=object(v,name+"."+role+"["+i+"]");
        const model=str(x.model,"model"); splitModel(model);
        if(models.has(model)) throw new Error("Duplicate model in "+name+"/"+role+": "+model);
        models.add(model);
        const level=str(x.thinkingLevel,"thinkingLevel");
        if (!(LEVELS as readonly string[]).includes(level)) throw new Error("Invalid thinkingLevel: "+level);
        return {model,thinkingLevel:level as Level};
      });
    }
    const requireRole = (v:unknown,path:string) => {
      const role=key(v,path);
      if (!own(roles,role)) throw new Error(name+": unknown role "+role+" at "+path);
      return role;
    };
    const defaultRole=requireRole(p.defaultRole,"defaultRole");
    const directRole=requireRole(p.directRole ?? defaultRole,"directRole");
    const skills: Record<string,string> = Object.create(null);
    for (const [skill,role] of Object.entries(object(p.skills??{},name+".skills"))) skills[key(skill,"skill name")]=requireRole(role,"skills."+skill);
    if (p.rules !== undefined && !Array.isArray(p.rules)) throw new Error(name+".rules must be an array");
    const rules = ((p.rules??[]) as unknown[]).map(v=>{
      const r=object(v,"rule"), pattern=str(r.pattern,"rule.pattern");
      if(pattern.length>500) throw new Error("rule.pattern exceeds 500 characters");
      new RegExp(pattern,"iu");
      return {pattern,role:requireRole(r.role,"rule.role")};
    });
    const maxHandoffs=p.maxHandoffs??4;
    if(typeof maxHandoffs!=="number" || !Number.isInteger(maxHandoffs) || maxHandoffs<0 || maxHandoffs>12) throw new Error("maxHandoffs must be integer 0..12");
    if(p.reviewAfterImplement!==undefined && typeof p.reviewAfterImplement!=="boolean") throw new Error("reviewAfterImplement must be boolean");
    const roleInstructions:Record<string,string>=Object.create(null);
    for(const [role,instruction] of Object.entries(object(p.roleInstructions??{},name+".roleInstructions"))){
      requireRole(role,"roleInstructions");
      roleInstructions[role]=str(instruction,name+".roleInstructions."+role);
      if(roleInstructions[role].length>2000) throw new Error("roleInstructions max 2000 characters each");
    }
    if(p.workflow!==undefined&&!Array.isArray(p.workflow)) throw new Error(name+".workflow must be an array");
    const workflow=((p.workflow??[]) as unknown[]).map(v=>str(v,"workflow instruction"));
    if(workflow.length>20||workflow.some(s=>s.length>2000)) throw new Error("workflow max 20 instructions, 2000 characters each");
    profiles[name]={roles,defaultRole,directRole,skills,rules,maxHandoffs,reviewAfterImplement:p.reviewAfterImplement===true,roleInstructions,workflow};
  }
  if(!Object.keys(profiles).length) throw new Error("At least one profile is required");
  return {version:1,profiles};
}

export function parseSelection(config:Config, id:string): {profile:string; role?:string}|undefined {
  const [profile,role,...rest]=id.split("--");
  if(rest.length || !own(config.profiles,profile) || (role!==undefined&&!own(config.profiles[profile].roles,role))) return undefined;
  return {profile,role};
}

export function validState(profileName:string,p:Profile,s:unknown): State|undefined {
  if(!s || typeof s!=="object") return;
  const x=s as State;
  if(x.version!==1 || x.profile!==profileName || !own(p.roles,x.role) || typeof x.model!=="string" ||
    !p.roles[x.role].some(c=>c.model===x.model && c.thinkingLevel===x.thinkingLevel) ||
    !Number.isInteger(x.handoffs) || x.handoffs<0 || typeof x.reason!=="string") return;
  return x;
}

export function contentText(content:RouteMessage["content"]):string {
  return typeof content==="string"?content:(content??[]).filter(b=>b.type==="text"&&typeof b.text==="string").map(b=>b.text).join("\n");
}
export function latestUserText(messages:readonly RouteMessage[]): string {
  for(let i=messages.length-1;i>=0;i--) if(messages[i].role==="user") return contentText(messages[i].content);
  return "";
}
function escapeRegExp(s:string):string { return s.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"); }
function skillAndTask(text:string): {skill?:string; task:string} {
  // Pi 1.10.0 expands /skill:name into this outer block; do not classify the loaded skill body.
  const trimmed=text.trim();
  const expanded=trimmed.match(/^<skill name="([^"]+)" location="[^"]+">\n[\s\S]*?\n<\/skill>(?:\n\n([\s\S]*))?$/);
  if(expanded) return {skill:expanded[1], task:(expanded[2]??"").trim()};
  const command=trimmed.match(/^\/skill:([a-z0-9-]+)(?:\s|$)/i);
  return {skill:command?.[1].toLowerCase(),task:trimmed};
}
export function classify(p:Profile,text:string,previous?:State): {role:string;reason:string} {
  const {skill,task}=skillAndTask(text);
  const marker=task.match(/^\[route:([a-z][a-z0-9-]*)\](?:\s|$)/i);
  if(marker) {
    const role=marker[1].toLowerCase();
    if(!own(p.roles,role)) throw new Error("Unknown [route:"+role+"] role; configured: "+Object.keys(p.roles).join(", "));
    return {role,reason:"explicit user role"};
  }
  if(skill && own(p.skills,skill)) return {role:p.skills[skill],reason:"skill: "+skill};
  // Natural-language invocation must be an explicit leading call, not a mere mention.
  for(const [name,role] of Object.entries(p.skills)) {
    const n=escapeRegExp(name);
    const re=new RegExp("^(?:请\\s*)?(?:使用|调用|执行|运行|用|use\\s+|run\\s+|invoke\\s+)(?:\\s*)[\x60\"']?"+n+"[\x60\"']?(?=\\s|技能|skill|[，。,:：]|$)","iu");
    if(re.test(task)) return {role,reason:"skill: "+name};
  }
  // Bound user text to keep administrator-provided regex rules inexpensive.
  const sample=task.slice(0,4000);
  for(const rule of p.rules) if(new RegExp(rule.pattern,"iu").test(sample)) return {role:rule.role,reason:"rule: "+rule.pattern};
  if(previous && /^(?:继续(?:吧|执行|完成)?|接着做|好的|可以|同意|确认|是的|go ahead|continue|yes|ok(?:ay)?)[。！!,.\s]*$/iu.test(sample)) return {role:previous.role,reason:"follow-up: previous phase"};
  return {role:p.defaultRole,reason:skill?"unmapped skill: "+skill:"default"};
}

export function handoffMarker(role:string):string {return "MODEL_ROUTER_HANDOFF_V1 "+role;}
function readHandoff(messages:readonly RouteMessage[]):string|undefined {
  // Only successful tool results after the last assistant response. Ignore older results,
  // user text, read-file output and failed handoffs.
  let last=-1;
  for(let i=messages.length-1;i>=0;i--) if(messages[i].role==="assistant"||messages[i].role==="user"){last=i;break;}
  const targets=new Set<string>();
  for(const msg of messages.slice(last+1)) {
    if(msg.role!=="toolResult"||msg.toolName!==HANDOFF||msg.isError) continue;
    const line=contentText(msg.content).split("\n")[0];
    const m=line.match(/^MODEL_ROUTER_HANDOFF_V1 ([a-z][a-z0-9-]*)$/);
    if(m) targets.add(m[1]);
  }
  return targets.size===1?[...targets][0]:undefined;
}
export function decide(profileName:string,p:Profile,req:Request,fixedRole?:string):Decision {
  const state=validState(profileName,p,req.state);
  if(fixedRole) return {role:fixedRole,handoffs:0,reason:"manual role lock",sticky:state?.model};
  if(req.reason==="direct") return {role:p.directRole,handoffs:0,reason:"direct request"};
  if(req.reason==="user" || !state) {
    const c=classify(p,latestUserText(req.messages),state);
    return {...c,handoffs:0,sticky:state?.role===c.role?state.model:undefined};
  }
  if(req.reason==="continuation") {
    const target=readHandoff(req.messages);
    if(target && target!==state.role && own(p.roles,target) && state.handoffs<p.maxHandoffs)
      return {role:target,handoffs:state.handoffs+1,reason:"agent handoff: "+state.role+" → "+target};
  }
  return {role:state.role,handoffs:state.handoffs,reason:state.reason,sticky:state.model};
}
export function orderedCandidates(p:Profile,d:Decision):Candidate[] {
  const list=p.roles[d.role];
  if(!d.sticky) return list;
  return [...list.filter(c=>c.model===d.sticky),...list.filter(c=>c.model!==d.sticky)];
}
export function makeState(profile:string,d:Decision,c:Candidate,previous?:unknown):State {
  const state:State={version:1,profile,role:d.role,model:c.model,thinkingLevel:c.thinkingLevel,handoffs:d.handoffs,reason:d.reason};
  const old=previous as State|undefined;
  return old && Object.keys(state).every(k=>state[k as keyof State]===old[k as keyof State])?old:state;
}
