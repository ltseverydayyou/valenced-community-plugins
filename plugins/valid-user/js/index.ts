// ValidUser Plus, derived from k1ng_op's ValidUser (GPL-3.0).
// The resolver uses only Discord's normal user endpoint and locally available data.
// Deliberately never suppresses a genuine access-denied dialog or fabricates users.
// @ts-nocheck -- Discord's private Flux payload shapes vary between client versions.
import { Dispatcher } from '@valenced/discord/common/flux'
import { Stores } from '@valenced/discord/flux'
import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'

const SNOWFLAKE = /^\d{17,20}$/
const TEXT_KEYS = new Set([
  'content', 'description', 'rawDescription', 'raw_description',
  'title', 'rawTitle', 'raw_title', 'name', 'rawName', 'raw_name',
  'value', 'rawValue', 'raw_value', 'text', 'label', 'placeholder',
  'question', 'answer', 'prompt'
])
const BRANCH_KEYS = new Set([
  'embeds', 'fields', 'author', 'footer', 'components', 'accessory',
  'items', 'options', 'poll', 'question', 'answers', 'poll_media',
  'pollMedia', 'message', 'referencedMessage', 'referenced_message',
  'messageSnapshots', 'message_snapshots', 'forwardedMessage',
  'forwarded_message', 'text', 'description', 'content', 'value'
])
const validId = id => typeof id === 'string' && SNOWFLAKE.test(id)
const validUser = (u, id) => u && validId(u.id) && (!id || id === u.id)
  && typeof u.username === 'string' && u.username.length > 0
  && u.username !== 'Unknown User' && u.username !== 'unknown-user'
const asArray = value => Array.isArray(value) ? value : value?.toArray?.() ?? []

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
    if (typeof embed[raw] === 'string') out[key] = embed[raw]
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
  const footer = embed.footer?.rawText ?? embed.footer?.text
  const name = embed.author?.rawName ?? embed.author?.name
  if (typeof footer !== 'string' || typeof name !== 'string') return undefined
  const match = footer.match(/(?:^|\b)User\s*ID\s*:\s*(\d{17,20})(?!\d)/i)
  if (!match || !deniedIds.has(match[1])) return undefined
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
  start({cleanup, plugin}) {
    const fetched = new Map()
    const denied = new Map()
    const pending = new Set()
    const refreshed = new Map()
    const raw = new Map()
    let scanTimer, requestTimer, initTimer, active = true, busy = false, channel, pauseUntil = 0
    let http, refreshing = false, didLogScan = false, didLogFailure = false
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
        pending.clear()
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
        const deniedIds = new Set([...ids].filter(id=>!localUser(id)&&(denied.get(id)||0)>Date.now()))
        const originalEmbeds = source?.embeds ?? message.embeds ?? []
        const labels = originalEmbeds.map(e=>reportedLogLabel(e,deniedIds)).filter(Boolean)
        if (!resolved.length && !labels.length) continue
        const signature = resolved.map(u=>u.id+':'+u.username+':'+(u.global_name||u.globalName||'')).sort().join('|')+'|'+labels.map(l=>l.id+':'+l.label).sort().join('|')
        if (refreshed.get(message.id) === signature) continue
        // Dispatch only a local Flux update. Include embeds/components as well as text so their
        // mention renderers reparse with the real user object, not just ordinary chat.
        boundedSet(refreshed,message.id,signature)
        try {
          if (!source && Array.isArray(message.embeds)) boundedSet(raw,message.id,{embeds:message.embeds.map(rawEmbed)},240)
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
      pending.clear(); fetched.clear(); denied.clear(); raw.clear(); refreshed.clear()
    })
    initTimer=setTimeout(initialize,500)
  }
})
