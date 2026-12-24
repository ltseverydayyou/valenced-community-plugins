import vm from 'node:vm';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const ids = Array.from({length:12},(_,i)=>'12345678901234567'+i);
const user = (id,bot=false)=>({id,username:'user'+id.slice(-1),bot});
const [a,b,c,d,e,f,g,h,i,j,k,l] = ids;
let now=0, seq=0, timers=new Map, subscriptions=new Map, users=new Map(), lookups=[], updates=[], cleanups=[], errors=[], messages=[];
let channel='123456789012345678';
const Dispatcher={
 subscribe(event,fn){if(!subscriptions.has(event)) subscriptions.set(event,new Set); subscriptions.get(event).add(fn)},
 unsubscribe(event,fn){subscriptions.get(event)?.delete(fn)},
 dispatch(event){if(event.type==='USER_UPDATE') users.set(event.user.id,event.user); if(event.type==='MESSAGE_UPDATE') updates.push(event.message); for(const fn of subscriptions.get(event.type)||[])fn(event)}
};
let renderer, alertPatch, clipboardWrites=0, toastWrites=0, allowedProfileId, opened=[], dialogs=[]
const ctx={
 valenced:{discord:{common:{flux:{Dispatcher}},flux:{Stores:{UserStore:{getUser:id=>users.get(id)},SelectedChannelStore:{getChannelId:()=>channel},MessageStore:{getMessages:()=>({toArray:()=>messages})}}}},modules:{finders:{lookupModule:()=>[{HTTP:{get:async({url})=>{const parts=url.split('/');const id=parts.at(-1)==='profile'?parts.at(-2):parts.at(-1);if(parts.at(-1)==='profile'){if(id===allowedProfileId)return {status:200,body:{user:user(id),user_profile:{user_id:id}}};throw {status:403}}lookups.push(id);if(id===h)throw {status:403}; return {body:user(id,id===b)}}}}],filters:{withProps(){}}}}},
 plugin: p=>p,
 setTimeout:(fn,delay)=>{timers.set(++seq,{fn,time:now+delay});return seq},
 clearTimeout:id=>timers.delete(id),
 Date:{now:()=>now}
};
Object.defineProperty(ctx.valenced.discord.common,'flux',{get(){if(now<1000)throw new Error('Index not initialized');return {Dispatcher}}});
const clip={setString(){clipboardWrites++}};
const toast={open(){toastWrites++}};
const alertObj={show(){},close(){},openLazy(){},confirm(){}};
ctx.valenced.externals={ReactNativeClipboard:{Clipboard:clip}};
ctx.valenced.discord.actions={ToastActionCreators:toast};
ctx.valenced.modules.finders.getModules=(filter,cb)=>{cb(filter?.kind==='row'?{prototype:{generate(){}}}:alertObj);return ()=>{}};
ctx.valenced.modules.finders.filters.withName=name=>({kind:name==='RowManager'?'row':'profile',and(){return this}});
ctx.valenced.modules.finders.filters.withDependencies=Object.assign(()=>({}),{ordered:()=>({}),relative:()=>({})});
ctx.valenced.discord.flux.withStoreName=()=>({kind:'store'});
ctx.valenced.discord.common.logger={LoggerModuleId:1};ctx.valenced.discord.common.importTracker={ImportTrackerModuleId:2};
const lookupOriginal=ctx.valenced.modules.finders.lookupModule;
ctx.valenced.modules.finders.lookupModule=filter=>filter?.kind==='profile'?[(opts)=>opened.push(opts.userId)]:filter?.kind==='store'?[{},1]:lookupOriginal(filter);
ctx.valenced.patcher={instead:(target,key,fn)=>{
 if(key==='generate'){renderer=fn;return ()=>{}}
 if(key==='show'){alertPatch=fn;return ()=>{}}
 const resolved=key==='setString'?clip:toast;
 const old=resolved[key];resolved[key]=(...args)=>fn(args,old);return ()=>{resolved[key]=old}
}};
const code=fs.readFileSync('validuser-dist/index.js','utf8');
const plugin=vm.runInNewContext(code,ctx).default;
async function run(ms) {
 const end=now+ms;
 for(let n=0;n<1000;n++){
   const next=[...timers.entries()].sort((a,b)=>a[1].time-b[1].time)[0];
   if(!next||next[1].time>end)break;
   now=next[1].time;timers.delete(next[0]);next[1].fn();await new Promise(resolve=>setImmediate(resolve));
 }
 now=end
}
users.set(a,user(a));
messages=[{
 id:'223456789012345678',channel_id:channel,content:'<@'+a+'> <@!'+b+'>',
 embeds:[{rawTitle:'<@'+c+'>',rawDescription:'<@'+d+'>',fields:[{rawName:'<@'+e+'>',rawValue:'<@'+f+'>'} ]},{author:{name:'example_user'},footer:{text:'User ID: '+h+' | Today'},description:'<@'+h+'>'},{author:{name:'wrong'},footer:{text:'User ID: '+l},description:'<@'+h+'>'}],
 components:[{type:17,components:[{type:10,content:'<@'+g+'> <@'+h+'>'}]}],
 messageSnapshots:[{message:{content:'<@'+i+'>'}}],
 poll:{question:{text:'<@'+j+'>'}},
 mentions:[],author:user(k)
},{
 id:'223456789012345679',channel_id:channel,content:'<@'+k+'> <@&'+l+'> <#'+l+'> `<@'+l+'>` \\<@'+l+'>',
 mentions:[],author:user(k)
}];
plugin.start({cleanup:fn=>cleanups.push(fn),plugin:{reportError:e=>errors.push(e)}});
await run(25000);
assert.equal(errors.length,0);
console.log("lookups",lookups,"users",[...users.keys()],"updates",updates.length,"timers",timers.size,"errors",errors);
for(const id of [a,b,c,d,e,f,g,i,j,k])assert(users.has(id),id);
assert(!users.has(h));assert(!users.has(l));
assert.equal(lookups.filter(x=>x===h).length,1);
assert(!lookups.includes(a));assert(!lookups.includes(k));
assert(users.get(b).bot);
const last=updates.filter(x=>x.id===messages[0].id).at(-1);
assert(last.mentions.some(u=>u.id===g));
assert(last.embeds[0].title.includes(c));
assert(last.embeds[0].description.includes(d));
assert(last.embeds[0].fields[0].name.includes(e));
assert(last.embeds[0].fields[0].value.includes(f));
assert.equal(last.embeds[1].description,'@example_user (log name)');
assert.equal(last.embeds[2].description,'<@'+h+'>');
assert(!last.mentions.some(u=>u.id===h));
assert.equal(last.components[0].components[0].content,messages[0].components[0].components[0].content);
const testRow={type:1,message:{content:[{type:'mention',userId:a,content:[{type:'text',content:'<@'+a+'>'}]}],embeds:[{}, {description:[{type:'mention',userId:h,content:[{type:'text',content:'<@'+h+'>'}]}]}]}};
const fixed=renderer([{message:messages[0]}],()=>testRow);
assert.equal(fixed.message.content[0].content[0].content,'@user0');
assert.equal(fixed.message.embeds[1].description[0].type,'text');
assert.equal(fixed.message.embeds[1].description[0].content,'@example_user (log name)');
assert.equal(testRow.message.embeds[1].description[0].type,'mention');
const props={title:"You don't have access to this link.",body:"This link is to a user you don't have access to.",onConfirmSecondary(){clip.setString(a);toast.open('copy')}};
alertPatch([props],x=>dialogs.push(x));
await new Promise(resolve=>setImmediate(resolve));
const preview=dialogs.at(-1);
assert(preview.title.includes('user0'));assert(preview.body.includes('native profile could not be opened'));
assert.equal(preview.onConfirmSecondary,props.onConfirmSecondary);
assert.equal(clipboardWrites,0);assert.equal(toastWrites,0);
const ordinary={title:'Other alert',body:'Other text',onConfirmSecondary(){}};
assert.equal(alertPatch([ordinary],x=>x),ordinary);
allowedProfileId=b;
const allowedProps={...props,onConfirmSecondary(){clip.setString(b);toast.open('copy')}};
alertPatch([allowedProps],x=>dialogs.push(x));
await new Promise(resolve=>setImmediate(resolve));
assert.deepEqual(opened,[b]);assert.equal(dialogs.length,1);
const before=updates.length;
await run(20000);assert.equal(updates.length,before);
for(const fn of cleanups)fn();
assert.equal(timers.size,0);
assert([...subscriptions.values()].every(s=>s.size===0));
console.log('PASS: cached, bot/user, mentions, raw embed title/description/fields, components, snapshots, polls, role/channel/code exclusions, refusal, bounded redraw and cleanup');
