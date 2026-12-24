// ValidUser Plus, derived from k1ng_op's ValidUser (GPL-3.0).
// The resolver uses only Discord's normal user endpoint and locally available data.
// Deliberately never suppresses a genuine access-denied dialog or fabricates users.
// @ts-nocheck -- Discord's private Flux payload shapes vary between client versions.
import { Dispatcher } from '@valenced/discord/common/flux'
import { Stores, withStoreName } from '@valenced/discord/flux'
import { getModules, lookupModule } from '@valenced/modules/finders'
import { withDependencies, withName, withProps } from '@valenced/modules/finders/filters'

import { instead } from '@valenced/patcher'
import { ToastActionCreators } from '@valenced/discord/actions'
import { Clipboard } from '@valenced/externals/react-native-clipboard'
import { lookupModuleWithImportedPath } from '@valenced/discord/utils/modules/finders'
import { LoggerModuleId } from '@valenced/discord/common/logger'
import { ImportTrackerModuleId } from '@valenced/discord/common/import-tracker'
import { getModuleDependencies } from '@valenced/modules/metro/utils'

const SNOWFLAKE = /^\d{17,20}$/
const TEXT_KEYS = new Set([
  'content', 'description', 'rawDescription', 'raw_description',
  'title', 'rawTitle', 'raw_title', 'name', 'rawName', 'raw_name',
  'value', 'rawValue', 'raw_value', 'text', 'label', 'placeholder',
  'question', 'answer', 'prompt', 'rawText', 'raw_text', 'rawContent', 'raw_content', 'markdown'
])
const BRANCH_KEYS = new Set([
  'embeds', 'fields', 'author', 'footer', 'components', 'accessory',
  'items', 'options', 'poll', 'question', 'answers', 'poll_media',
  'pollMedia', 'message', 'referencedMessage', 'referenced_message',
  'messageSnapshots', 'message_snapshots', 'forwardedMessage',
  'forwarded_message', 'text', 'description', 'content', 'value', 'children', 'nodes', 'rawDescription', 'raw_description', 'rawText', 'raw_content', 'data', 'messageRecord'
])
const validId = id => typeof id === 'string' && SNOWFLAKE.test(id)
const validUser = (u, id) => u && validId(u.id) && (!id || id === u.id)
  && typeof u.username === 'string' && u.username.length > 0
  && u.username !== 'Unknown User' && u.username !== 'unknown-user'
const asArray = value => Array.isArray(value) ? value : value?.toArray?.() ?? []
const pickText = (...values) => values.find(v=>typeof v==='string')
function astText(value, depth=0) {
  if (typeof value==='string') return value
  if (!value || depth>10 || typeof value!=='object') return ''
  if (Array.isArray(value)) return value.map(v=>astText(v,depth+1)).join('')
  const type=String(value.type??'').toLowerCase()
  if (type==='usermention' || type==='user_mention' || type==='mention') {
    const id=value.userId??value.user_id??(type!=='mention'?value.id:undefined)
    if (validId(id)) return '<@'+id+'>'
  }
  return astText(value.content??value.text??value.children??value.nodes,depth+1)
}

function collectIds(message) {
  const ids = new Set()
  const seen = new Set()
  let budget = 1000
  const visit = (value, depth) => {
    if (!value || depth > 12 || --budget <= 0 || ids.size >= 24) return
    if (typeof value === 'string') {
      // Ignore literal code and escaped mentions; don't mistake roles/channels for users.
      const clean = value.replace(/\x60{3}[\s\S]*?\x60{3}|\x60[^\x60\n]*\x60|\\[<@]/g, '')
      for (const match of clean.matchAll(/<@!?(\d{17,20})>|https?:\/\/(?:(?:canary|ptb|www)\.)?discord(?:app)?\.com\/users\/(\d{17,20})(?!\d)/g)) {
        ids.add(match[1] || match[2])
        if (ids.size >= 24) break
      }
      return
    }
    if (typeof value !== 'object' || seen.has(value)) return
    seen.add(value)
    const type=String(value.type??'').toLowerCase()
    if (type==='usermention'||type==='user_mention'||type==='mention') {
      const id=value.userId??value.user_id??(type!=='mention'?value.id:undefined)
      if (validId(id)) ids.add(id)
    }
    const items=asArray(value)
    if (!Array.isArray(value)&&items.length) { for(const item of items) visit(item,depth+1); return }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1)
      return
    }
    for (const key of new Set([...TEXT_KEYS,...BRANCH_KEYS])) {
      if (typeof value[key] === 'string' && TEXT_KEYS.has(key)) visit(value[key], depth + 1)
      else if (BRANCH_KEYS.has(key) && typeof value[key] === 'object') visit(value[key], depth + 1)
    }
  }
  visit(message, 0)
  return ids
}

function rawEmbed(embed) {
  // MessageStore can expose parsed/raw aliases rather than REST Embed shapes.
  const out = {...embed}
  for (const [raw, key] of [['rawTitle','title'],['rawDescription','description']]) {
    const snake=raw==='rawTitle'?'raw_title':'raw_description'
    const text=pickText(embed[raw],embed[snake],embed[key])
    if (text!==undefined) out[key]=text
  }
  if (Array.isArray(embed.fields)) out.fields = embed.fields.map(field => ({
    ...field, name: typeof field.rawName === 'string' ? field.rawName : field.name,
    value: typeof field.rawValue === 'string' ? field.rawValue : field.value
  }))
  for (const key of ['author','footer','image','thumbnail','video']) {
    if (!embed[key]) continue
    const part = {...embed[key]}
    for (const [camel,snake] of [['iconURL','icon_url'],['iconProxyURL','proxy_icon_url'],['proxyURL','proxy_url']]) {
      if (part[camel] !== undefined && part[snake] === undefined) part[snake] = part[camel]
    }
    out[key] = part
  }
  return out
}

// Logs often already contain the username and an explicit matching footer ID.
// If Discord refuses the user lookup, reuse that visible label as plain text;
// never enter it in UserStore or pretend it is a verified clickable identity.
function reportedLogLabel(embed, deniedIds) {
  const footer = pickText(embed.footer?.rawText,embed.footer?.text) ?? astText(embed.footer?.text)
  const name = pickText(embed.author?.rawName,embed.author?.name) ?? astText(embed.author?.name)
  if (typeof footer !== 'string' || typeof name !== 'string') return undefined
  const match = footer.match(/(?:^|\b)User\s*ID\s*:\s*(\d{17,20})(?!\d)/i)
  if (!match || !deniedIds.has(match[1])) return undefined
  // Only derive a label when the embed actually contains a mention with that ID.
  if (!collectIds({embeds:[embed]}).has(match[1])) return undefined
  const safe = name.trim().replace(/[\x00-\x1f\x7f<>@`*~|\\]/g,'').slice(0,80)
  if (!safe || safe === 'Unknown User') return undefined
  return {id:match[1],label:'@'+safe+' (log name)'}
}

function labelDeniedEmbed(embed, deniedIds) {
  const result = rawEmbed(embed)
  const reported = reportedLogLabel(result,deniedIds)
  if (!reported) return result
  const mention = new RegExp('<@!?'+reported.id+'>','g')
  const replace = value => typeof value === 'string' ? value.replace(mention,reported.label) : value
  for (const key of ['title','description','rawTitle','rawDescription']) {
    if (typeof result[key] === 'string') result[key] = replace(result[key])
  }
  if (Array.isArray(result.fields)) result.fields = result.fields.map(f=>({
    ...f,name:replace(f.name),value:replace(f.value),
    ...(typeof f.rawName==='string'?{rawName:replace(f.rawName)}:{}),
    ...(typeof f.rawValue==='string'?{rawValue:replace(f.rawValue)}:{})
  }))
  return result
}

// Native Android/iOS chat receives RowManager's parsed content, not the
// MessageStore object directly. Copy render nodes rather than alter a message.
function renderRow(row, record, lookup) {
  if (row?.type!==1 || !row.message || !record) return row
  let changed=false, budget=2500
  const visit=(value,labels,depth=0)=>{
    if (!value || depth>14 || --budget<0 || typeof value!=='object') return value
    if (Array.isArray(value)) {
      const updated=value.map(v=>visit(v,labels,depth+1))
      return updated.some((v,i)=>v!==value[i])?updated:value
    }
    const type=String(value.type??'').toLowerCase()
    if (type==='codeblock'||type==='inlinecode'||type==='code'||type==='code_block') return value
    const displayed=astText(value.content)
    const rawMention=displayed.match(/^<@!?(\d{17,20})>$/)
    const id=value.userId??value.user_id??(type==='mention'&&!value.roleId?rawMention?.[1]:undefined)
    if ((type==='mention'||type==='usermention'||type==='user_mention') && validId(id)) {
      const unresolved=displayed.includes('<@'+id+'>') || displayed.includes('<@!'+id+'>') ||
        /^@?(?:unknown[- ]user|deleted[- ]user)$/i.test(displayed)
      if (unresolved) {
        const user=lookup(id)
        if (validUser(user,id)) {
          const label='@'+(user.globalName??user.global_name??user.username)
          changed=true
          return {...value,content:[{type:'text',content:label}]}
        }
        if (labels.has(id)) {
          changed=true
          return {type:'text',content:labels.get(id)}
        }
      }
    }
    let out=value
    // Native embed and component rows are nested trees of render nodes.
    for(const key of ['content','description','title','fields','value','name','inContent','items','components','children','text','accessory','message','referencedMessage','messageSnapshots','poll','answers','question']) {
      const old=value[key]
      if (old && typeof old==='object') {
        const next=visit(old,labels,depth+1)
        if(next!==old) { if(out===value)out={...value};out[key]=next }
      } else if (typeof old==='string' && ['content','description','title','value','text','name'].includes(key) && !old.includes('`')) {
        const next=old.replace(/<@!?(\d{17,20})>/g,(literal,id)=>{
          const known=lookup(id)
          return validUser(known,id)?'@'+(known.globalName??known.global_name??known.username):labels.get(id)??literal
        })
        if(next!==old) {changed=true;if(out===value)out={...value};out[key]=next}
      }
    }
    return out
  }
  const msg=row.message
  const replacement=visit(msg,new Map())
  const records=asArray(record.embeds)
  const rendered=asArray(msg.embeds)
  const embeds=rendered.map((e,i)=>{
    const original=records[i]
    const labels=new Map()
    if(original){
      const ids=collectIds({embeds:[original]})
      const unknown=new Set([...ids].filter(id=>!lookup(id)))
      const reported=reportedLogLabel(original,unknown)
      if(reported)labels.set(reported.id,reported.label)
    }
    return visit(e,labels)
  })
  const changedEmbeds=embeds.some((e,i)=>e!==rendered[i])
  if(changed||changedEmbeds||replacement!==msg){
    return {...row,changeType:2,message:{...replacement,...(changedEmbeds?{embeds}: {})}}
  }
  return row
}

// Handle only Discord's normal "no access" user-link dialog. Do NOT invoke
// a hidden profile route or fetch more data after a refusal. Instead present
// the identity already present in the local cache or explicitly shown in a log.
function localInfoDialog(props, lookup, labelLookup, onId) {
  if (!props || typeof props!=='object' || typeof props.onConfirmSecondary!=='function') return props
  let title='You don\'t have access to this link.'
  let body='This link is to a user you don\'t have access to.'
  try {
    const intl=lookupModule(withProps('intl','t','getAvailableLocales'))[0]
    const t=intl?.t
    if(t?.r0DLNm && t?.Fqqbhg) {
      title=intl.intl.formatToPlainString(t.r0DLNm)
      body=intl.intl.formatToPlainString(t.Fqqbhg)
    }
  } catch {}
  if(props.title!==title||props.body!==body)return props
  let id
  const restore=[]
  try {
    restore.push(instead(Clipboard,'setString',([text])=>{if(validId(text))id=text}))
    restore.push(instead(ToastActionCreators,'open',()=>{}))
    props.onConfirmSecondary()
  } finally {for(const undo of restore.reverse())undo()}
  if(!id)return props
  onId?.(id)
  const user=lookup(id)
  const logName=labelLookup(id)
  if(!validUser(user,id)&&!logName)return props
  const name=validUser(user,id)?(user.globalName??user.global_name??user.username):logName
  const detail=validUser(user,id)?'Username: @'+user.username:'Name reported by the visible log'
  return {...props,title:name+' (local preview)',body:detail+'\nUser ID: '+id+'\n\nThe native profile could not be opened. You can still copy the ID.'}
}

// Original ValidUser locates Discord's native profile sheet. We only invoke
// that normal UI after the authenticated client receives an allowed, full
// profile response from Discord; a refusal or a limited response is final.
function findNativeProfileSheet(storage) {
  function remember(fn,id){
    try{
      const deps=getModuleDependencies(id)
      if(Number.isInteger(id)&&Array.isArray(deps)&&deps.length>=3&&deps.every(Number.isInteger)&&fn.name){
        const metadata={id,deps:[...deps],name:fn.name}
        void storage?.set({profileModule:metadata}).catch(()=>{})
      }
    }catch{}
    return fn
  }
  // Native module path used by another maintained Valenced community plugin.
  try {
    const [module,id]=lookupModuleWithImportedPath('modules/user_profile/native/showUserProfileActionSheet.tsx')
    const fn=module?.default??module
    if(typeof fn==='function')return remember(fn,id)
  } catch {}
  const [direct,directId]=lookupModule(withName('showUserProfileActionSheet'))
  if(typeof direct==='function')return remember(direct,directId)
  const [exports,exportsId]=lookupModule(withProps('showUserProfileActionSheet'))
  if(typeof exports?.showUserProfileActionSheet==='function')return remember(exports.showUserProfileActionSheet.bind(exports),exportsId)
  // Reuse a module locator learned only from an actual native profile module,
  // and only if its full dependency map still matches. No user/account data is stored.
  try {
    const cached=storage?.cache?.profileModule
    if(Number.isInteger(cached?.id)&&Array.isArray(cached.deps)&&cached.deps.length>=3&&cached.deps.every(Number.isInteger)){
      const current=getModuleDependencies(cached.id)
      if(Array.isArray(current)&&current.length===cached.deps.length&&current.every((v,i)=>v===cached.deps[i])){
        const mod=globalThis.__r?.(cached.id)
        const fn=mod?.default??mod
        if(typeof fn==='function'&&fn.name===cached.name)return fn
        const named=mod?.showUserProfileActionSheet
        if(typeof named==='function'&&named.name===cached.name)return named.bind(mod)
      }
    }
  } catch {}
  // Cold-start matcher from the current Better Typing Indicators community
  // plugin: initialize only candidates matching this dependency fingerprint,
  // then require the exact native function name.
  try {
    const {ordered,relative}=withDependencies
    const [,userStoreId]=lookupModule(withStoreName('UserStore'))
    if(typeof userStoreId==='number'){
      const [cold,coldId]=lookupModule(withName('showUserProfileActionSheet').and(
        withDependencies(ordered([relative(1),LoggerModuleId,userStoreId,ImportTrackerModuleId]))
      ),{cached:false})
      if(typeof cold==='function')return remember(cold,coldId)
    }
  } catch {}
  return undefined
}

function allowedProfile(response,id) {
  const body=response?.body
  const status=response?.status??response?.statusCode
  return (status===undefined||(status>=200&&status<300)) &&
    validUser(body?.user,id) && body?.user_profile &&
    typeof body.user_profile==='object' &&
    (!body.user_profile.user_id||body.user_profile.user_id===id) &&
    !body.error && !body.code && !body.user_profile.is_restricted &&
    !body.user_profile.isRestricted
}

function updatePayload(message, channelId, users, snapshot, deniedIds) {
  const mentions = new Map()
  for (const u of asArray(message.mentions)) {
    const obj = typeof u === 'string' ? Stores.UserStore.getUser(u) : u
    if (validUser(obj)) mentions.set(obj.id, obj)
  }
  for (const user of users) if (validUser(user)) mentions.set(user.id, user)
  const out = {id: message.id, channel_id: channelId, mentions: [...mentions.values()].map(u=>({...u, id:u.id, username:u.username, global_name:u.global_name??u.globalName??null}))}
  if (typeof message.content === 'string') out.content = message.content
  if (Array.isArray(snapshot?.embeds)) out.embeds = snapshot.embeds.map(e=>labelDeniedEmbed(e,deniedIds))
  else if (Array.isArray(message.embeds)) out.embeds = message.embeds.map(e=>labelDeniedEmbed(e,deniedIds))
  if (Array.isArray(snapshot?.components)) out.components = snapshot.components
  else if (Array.isArray(message.components)) out.components = message.components.map(c=>({...c}))
  if (snapshot?.message_snapshots) out.message_snapshots = snapshot.message_snapshots
  if (snapshot?.referenced_message) out.referenced_message = snapshot.referenced_message
  if (snapshot?.poll) out.poll = snapshot.poll
  return out
}

export default plugin({
  jsonStorage:{load:true,default:{profileModule:null}},
  start({cleanup, plugin, jsonStorage}) {
    const fetched = new Map()
    const denied = new Map()
    const pending = new Set()
    const refreshed = new Map()
    const raw = new Map()
    const visibleLabels = new Map()
    const profilePending = new Set()
    const profileDenied = new Map()
    const profileTimers = new Set()
    let scanTimer, requestTimer, initTimer, active = true, busy = false, channel, pauseUntil = 0
    let http, nativeSheet, refreshing = false, didLogScan = false, didLogFailure = false, loggedFallback = false
    const bootTimers = new Set()
    const storeListeners = []
    const boundedSet = (map, key, value, limit=500) => {
      if (map.has(key)) map.delete(key)
      map.set(key,value)
      while (map.size > limit) map.delete(map.keys().next().value)
    }
    const currentChannel = () => Stores.SelectedChannelStore.getChannelId()
    const localUser = id => {
      const u = Stores.UserStore.getUser(id)
      return validUser(u,id) ? u : fetched.get(id)
    }
    const scheduleScan = () => {
      if (!active || scanTimer != null) return
      scanTimer = setTimeout(()=> { scanTimer = undefined; try { scan() } catch (e) { plugin.reportError(e) } }, 180)
    }
    const scheduleRequest = () => {
      if (!active || busy || requestTimer != null || !pending.size) return
      requestTimer = setTimeout(()=> { requestTimer = undefined; void pump() }, Math.max(1050, pauseUntil-Date.now()))
    }
    async function pump() {
      if (!active || busy || !pending.size) return
      if (Date.now() < pauseUntil) { scheduleRequest(); return }
      const id = pending.values().next().value
      pending.delete(id)
      if (localUser(id) || (denied.get(id) || 0) > Date.now()) { scheduleScan(); scheduleRequest(); return }
      busy = true
      const requestChannel = channel
      try {
        http ??= lookupModule(withProps('HTTP','post'))[0]
        if (!http?.HTTP?.get) throw new Error('Discord HTTP module unavailable')
        const result = await http.HTTP.get({url: '/users/' + id})
        if (!active || requestChannel !== currentChannel()) return
        if (!validUser(result?.body,id)) {
          if (!didLogFailure) { didLogFailure=true; console.warn("[ValidUser Plus] lookup returned no public identity") }
          boundedSet(denied,id,Date.now()+600000)
          return
        }
        boundedSet(fetched,id,result.body)
        Dispatcher.dispatch({type:'USER_UPDATE',user:result.body})
      } catch (err) {
        const status = err?.status ?? err?.statusCode ?? err?.response?.status
        if (!didLogFailure) { didLogFailure=true; console.warn('[ValidUser Plus] lookup not available; status='+String(status??'unknown')) }
        // Honor Discord refusals; do not retry an alternate endpoint or bypass permissions.
        boundedSet(denied,id,Date.now()+(status===403 || status===404 ? 3600000 : 600000))
        if (status===429) pauseUntil = Date.now()+Math.max(60000,1000*Number(err?.body?.retry_after || 0))
      } finally {
        busy = false
        if (active) { scheduleScan(); scheduleRequest() }
      }
    }
    function scan() {
      const next = currentChannel()
      if (next !== channel) {
        channel = next
        didLogScan=false; loggedFallback=false
        pending.clear()
        visibleLabels.clear()
        refreshed.clear()
        raw.clear()
      }
      if (!channel) return
      const messages = asArray(Stores.MessageStore.getMessages(channel)).slice(-160)
      if (messages.length && !didLogScan) {
        didLogScan=true
        console.warn('[ValidUser Plus] message resolver ready; loaded messages='+messages.length)
      }
      const candidates = new Map()
      // Cache user objects Discord actually supplied in the loaded channel, including bots.
      for (const message of messages) {
        for (const user of [...asArray(message.mentions), message.webhookId || message.webhook_id ? undefined : message.author]) {
          if (validUser(user)) candidates.set(user.id,user)
        }
      }
      for (const message of messages.slice().reverse()) {
        if (!validId(message.id)) continue
        const source = raw.get(message.id)
        const ids = new Set([...collectIds(message),...collectIds(source)])
        if (!ids.size) continue
        const resolved = []
        for (const id of ids) {
          let user = localUser(id)
          if (!user && candidates.has(id)) {
            user = candidates.get(id)
            boundedSet(fetched,id,user)
            Dispatcher.dispatch({type:'USER_UPDATE',user})
          }
          if (user) resolved.push(user)
          else if (pending.size<40 && (denied.get(id)||0)<=Date.now()) pending.add(id)
        }
        // Use the explicitly supplied log label immediately when the user isn't
        // cached, then upgrade to a real mention only if Discord supplies that user.
        const deniedIds = new Set([...ids].filter(id=>!localUser(id)))
        const originalEmbeds = asArray(source?.embeds ?? message.embeds)
        for(const e of originalEmbeds){
          const reported=reportedLogLabel(e,ids)
          if(reported)boundedSet(visibleLabels,reported.id,reported.label.replace(/^@| \(log name\)$/g,''),160)
        }
        const labels = originalEmbeds.map(e=>reportedLogLabel(e,deniedIds)).filter(Boolean)
        if (labels.length && !loggedFallback) { loggedFallback=true; console.warn('[ValidUser Plus] explicit log labels available') }
        if (!resolved.length && !labels.length) continue
        const signature = resolved.map(u=>u.id+':'+u.username+':'+(u.global_name||u.globalName||'')).sort().join('|')+'|'+labels.map(l=>l.id+':'+l.label).sort().join('|')
        if (refreshed.get(message.id) === signature) continue
        // Dispatch only a local Flux update. Include embeds/components as well as text so their
        // mention renderers reparse with the real user object, not just ordinary chat.
        boundedSet(refreshed,message.id,signature)
        try {
          if (!source && originalEmbeds.length) boundedSet(raw,message.id,{embeds:originalEmbeds.map(rawEmbed)},240)
          refreshing=true
          Dispatcher.dispatch({type:'MESSAGE_UPDATE',message:updatePayload(message,channel,resolved,raw.get(message.id),deniedIds)})
        } catch (e) { plugin.reportError(e) }
        finally { refreshing=false }
      }
      scheduleRequest()
    }
    function onEvent(event) {
      if (refreshing) return
      // Keep original REST-shaped embed/component payloads when Discord delivers them.
      const list = event?.messages ?? (event?.message ? [event.message] : [])
      for (const m of asArray(list)) {
        if (validId(m?.id) && (m.channel_id===currentChannel() || m.channelId===currentChannel())) {
          const previous = raw.get(m.id) || {}
          // Never copy arbitrary account data or retain history outside this channel.
          const entry = {...previous}
          for (const key of ['embeds','components','message_snapshots','referenced_message','poll']) {
            if (m[key] !== undefined) entry[key] = m[key]
          }
          boundedSet(raw,m.id,entry,240)
        }
      }
      scheduleScan()
    }
    const events = ['CHANNEL_SELECT','MESSAGE_CREATE','MESSAGE_UPDATE','LOAD_MESSAGES_SUCCESS',
      'LOAD_MESSAGES_AROUND_SUCCESS','SEARCH_MESSAGES_SUCCESS','MESSAGE_SEARCH_SUCCESS','MESSAGE_DELETE','USER_UPDATE','GUILD_MEMBER_UPDATE']
    const subscriptions = []
    let initializationAttempts = 0
    const initialize = () => {
      if (!active) return
      try {
        // Valenced loads plugins before Discord's index module on a cold launch.
        // Wait for the legitimate Flux APIs; never bind eager module references.
        if (typeof Dispatcher.subscribe !== 'function' ||
            typeof Stores.SelectedChannelStore?.getChannelId !== 'function') throw new Error('Flux is not ready')
        for (const name of events) {
          Dispatcher.subscribe(name,onEvent)
          subscriptions.push(name)
        }
        console.warn('[ValidUser Plus] Flux initialized')
        for (const store of [Stores.SelectedChannelStore, Stores.MessageStore]) {
          if (typeof store?.addChangeListener === 'function' && typeof store?.removeChangeListener === 'function') {
            try { store.addChangeListener(scheduleScan); storeListeners.push(store) } catch {}
          }
        }
        scheduleScan()
        for (const delay of [1000,3000,7000,15000]) {
          const timer=setTimeout(()=>{bootTimers.delete(timer);scheduleScan()},delay)
          bootTimers.add(timer)
        }
      } catch (error) {
        for (const name of subscriptions.splice(0)) {
          try { Dispatcher.unsubscribe(name,onEvent) } catch {}
        }
        if (initializationAttempts===0) console.warn("[ValidUser Plus] waiting for Flux")
        if (++initializationAttempts < 120) initTimer=setTimeout(initialize,500)
        else plugin.reportError(error)
      }
    }
    cleanup(()=>{
      active=false
      if (initTimer!=null) clearTimeout(initTimer)
      for (const timer of bootTimers) clearTimeout(timer)
      bootTimers.clear()
      for (const store of storeListeners) { try { store.removeChangeListener(scheduleScan) } catch {} }
      for (const name of subscriptions.splice(0)) { try { Dispatcher.unsubscribe(name,onEvent) } catch {} }
      if (scanTimer!=null) clearTimeout(scanTimer)
      if (requestTimer!=null) clearTimeout(requestTimer)
      pending.clear(); fetched.clear(); denied.clear(); raw.clear(); refreshed.clear(); visibleLabels.clear(); profilePending.clear();profileDenied.clear(); for(const timer of profileTimers)clearTimeout(timer);profileTimers.clear()
    })
    cleanup(getModules(withProps('show','close','openLazy','confirm'), alerts=>{
      if(!active)return
      cleanup(instead(alerts,'show',function(args,original){
        let props=args[0], id
        try {props=localInfoDialog(props,localUser,key=>visibleLabels.get(key),key=>{id=key})}
        catch(e){plugin.reportError(e)}
        if(!id || (profileDenied.get(id)||0)>Date.now()) return original.call(alerts,props,...args.slice(1))
        if(profilePending.has(id))return
        // Explicit click only; never attempt alternate routes after a refusal.
        profilePending.add(id)
        const requestedChannel=currentChannel()
        let timer
        const showFallback=()=>{if(active&&currentChannel()===requestedChannel)original.call(alerts,props,...args.slice(1))}
        void (async()=>{
          try {
            http??=lookupModule(withProps('HTTP','post'))[0]
            if(!http?.HTTP?.get)throw new Error('Profile HTTP unavailable')
            const timeout=new Promise((_,reject)=>{
              timer=setTimeout(()=>{profileTimers.delete(timer);reject(new Error('Profile timeout'))},4500)
              profileTimers.add(timer)
            })
            const result=await Promise.race([http.HTTP.get({url:'/users/'+id+'/profile'}),timeout])
            if(!active||currentChannel()!==requestedChannel)return
            console.warn('[ValidUser Plus] profile response allowed='+Boolean(allowedProfile(result,id)))
            if(!allowedProfile(result,id)){
              boundedSet(profileDenied,id,Date.now()+600000,160)
              showFallback();return
            }
            nativeSheet??=findNativeProfileSheet(jsonStorage)
            if(!nativeSheet){console.warn('[ValidUser Plus] native profile sheet not found');showFallback();return}
            console.warn('[ValidUser Plus] allowed profile opened through Discord native sheet')
            nativeSheet({userId:id,channelId:requestedChannel})
          } catch(error) {
            boundedSet(profileDenied,id,Date.now()+600000,160)
            console.warn('[ValidUser Plus] profile unavailable; using local preview')
            showFallback()
          } finally {
            if(timer!=null){clearTimeout(timer);profileTimers.delete(timer)}
            profilePending.delete(id)
          }
        })()
      }))
    }))
    // Register the real native row renderer as early as Valenced exposes it.
    cleanup(getModules(withName('RowManager'), ({prototype})=>{
      if(!active || typeof prototype?.generate!=='function')return
      cleanup(instead(prototype,'generate',function(args,original){
        const row=original.apply(this,args)
        try{return renderRow(row,args[0]?.message,localUser)}
        catch(e){plugin.reportError(e);return row}
      }))
    }))
    initTimer=setTimeout(initialize,500)
  }
})
