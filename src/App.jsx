import { useEffect, useRef, useState } from 'react'
import {
  Heart, Send, LogOut, Check, CheckCheck, MessageCircle,
  LockKeyhole, ImagePlus, Trash2, Bell, BellOff, X
} from 'lucide-react'
import { configured, supabase } from './supabase'

const ACCOUNTS = [
  { key: 'user1', id: import.meta.env.VITE_USER1_ID, label: 'User 1', email: 'user1@ourprivatechat.local' },
  { key: 'user2', id: import.meta.env.VITE_USER2_ID, label: 'User 2', email: 'user2@ourprivatechat.local' }
]
const BUCKET = 'chat-images'

export default function App() {
  const [session, setSession] = useState(null)
  const [selected, setSelected] = useState('user1')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [messages, setMessages] = useState([])
  const [draft, setDraft] = useState('')
  const [partnerOnline, setPartnerOnline] = useState(false)
  const [partnerTyping, setPartnerTyping] = useState(false)
  const [sending, setSending] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [notificationsOn, setNotificationsOn] = useState(
    typeof Notification !== 'undefined' && Notification.permission === 'granted'
  )
  const bottomRef = useRef(null)
  const channelRef = useRef(null)
  const typingTimer = useRef(null)
  const fileRef = useRef(null)

  const me = ACCOUNTS.find(a => a.email === session?.user?.email)
  const partner = ACCOUNTS.find(a => a.key !== me?.key)

  useEffect(() => {
    if (!configured) return
    let mounted = true
    supabase.auth.getSession().then(({ data }) => {
      if (mounted) setSession(data.session)
    })
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, next) => setSession(next))
    return () => { mounted = false; subscription.unsubscribe() }
  }, [])

  async function login(e) {
    e.preventDefault()
    setError('')
    const account = ACCOUNTS.find(a => a.key === selected)
    if (!account?.id) return setError('User UUID পাওয়া যায়নি। .env ফাইল পরীক্ষা করুন।')
    const { data, error } = await supabase.auth.signInWithPassword({ email: account.email, password })
    if (error) setError(error.message)
    else { setPassword(''); setSession(data.session) }
  }

  async function decorateMessages(rows) {
    return Promise.all((rows || []).map(async message => {
      if (!message.image_path) return message
      const { data } = await supabase.storage.from(BUCKET).createSignedUrl(message.image_path, 60 * 60)
      return { ...message, image_url: data?.signedUrl || null }
    }))
  }

  function notifyIncoming(message) {
    if (message.sender_id === session?.user?.id) return
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') return
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      new Notification('Our Private Chat', {
        body: message.body || 'আপনাকে একটি ছবি পাঠানো হয়েছে।',
        tag: `chat-${message.id}`
      })
    }
  }

  useEffect(() => {
    if (!session || !me || !partner) return
    let alive = true

    async function loadMessages() {
      const { data, error } = await supabase.from('messages').select('*').order('created_at', { ascending: true }).limit(500)
      if (!alive) return
      if (error) { setError('মেসেজ লোড করা যায়নি: ' + error.message); return }
      const decorated = await decorateMessages(data)
      if (!alive) return
      setMessages(decorated)
      const unreadIds = (data || []).filter(m => m.recipient_id === session.user.id && !m.read_at).map(m => m.id)
      if (unreadIds.length) {
        await supabase.from('messages').update({ read_at: new Date().toISOString() }).in('id', unreadIds)
      }
    }
    loadMessages()

    const channel = supabase.channel('private-chat-room', {
      config: { presence: { key: session.user.id } }
    })
    channel
      .on('postgres_changes', { event: '*', schema: 'public', table: 'messages' }, async payload => {
        if (!alive) return
        if (payload.eventType === 'INSERT') {
          const [decorated] = await decorateMessages([payload.new])
          if (!alive) return
          setMessages(old => old.some(m => m.id === decorated.id) ? old : [...old, decorated])
          notifyIncoming(payload.new)
          if (payload.new.recipient_id === session.user.id && !payload.new.read_at) {
            await supabase.from('messages').update({ read_at: new Date().toISOString() }).eq('id', payload.new.id)
          }
        }
        if (payload.eventType === 'UPDATE') {
          setMessages(old => old.map(m => m.id === payload.new.id ? { ...m, ...payload.new } : m))
        }
        if (payload.eventType === 'DELETE') {
          setMessages(old => old.filter(m => m.id !== payload.old.id))
        }
      })
      .on('presence', { event: 'sync' }, () => {
        const state = channel.presenceState()
        setPartnerOnline(Boolean(state[partner.id]))
      })
      .on('broadcast', { event: 'typing' }, ({ payload }) => {
        if (payload.userId === session.user.id) return
        setPartnerTyping(Boolean(payload.typing))
        clearTimeout(typingTimer.current)
        if (payload.typing) typingTimer.current = setTimeout(() => setPartnerTyping(false), 2000)
      })
      .subscribe(async status => {
        if (status === 'SUBSCRIBED') {
          await channel.track({ userId: session.user.id, online_at: new Date().toISOString() })
        }
      })
    channelRef.current = channel
    return () => {
      alive = false
      clearTimeout(typingTimer.current)
      supabase.removeChannel(channel)
      channelRef.current = null
    }
  }, [session?.user?.id])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, partnerTyping])

  async function sendMessage(e) {
    e.preventDefault()
    const body = draft.trim()
    if (!body || sending || !session || !partner) return
    setSending(true)
    setError('')
    const { error } = await supabase.from('messages').insert({
      sender_id: session.user.id,
      recipient_id: partner.id,
      body
    })
    if (error) setError('মেসেজ পাঠানো যায়নি: ' + error.message)
    else {
      setDraft('')
      channelRef.current?.send({ type: 'broadcast', event: 'typing', payload: { userId: session.user.id, typing: false } })
    }
    setSending(false)
  }

  async function sendImage(file) {
    if (!file || !session || !partner) return
    if (!file.type.startsWith('image/')) { setError('শুধু ছবির ফাইল পাঠানো যাবে।'); return }
    if (file.size > 5 * 1024 * 1024) { setError('ছবির সাইজ সর্বোচ্চ 5 MB হতে পারবে।'); return }
    setUploading(true)
    setError('')
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_')
    const path = `${session.user.id}/${crypto.randomUUID()}-${safeName}`
    const { error: uploadError } = await supabase.storage.from(BUCKET).upload(path, file, {
      cacheControl: '3600', upsert: false, contentType: file.type
    })
    if (uploadError) {
      setError('ছবি আপলোড হয়নি: ' + uploadError.message)
      setUploading(false)
      return
    }
    const { error: insertError } = await supabase.from('messages').insert({
      sender_id: session.user.id,
      recipient_id: partner.id,
      body: '',
      image_path: path
    })
    if (insertError) {
      await supabase.storage.from(BUCKET).remove([path])
      setError('ছবির মেসেজ সংরক্ষণ হয়নি: ' + insertError.message)
    }
    setUploading(false)
    if (fileRef.current) fileRef.current.value = ''
  }

  async function deleteMessage(message) {
    if (message.sender_id !== session.user.id) return
    if (!window.confirm('এই মেসেজটি মুছে ফেলতে চান?')) return
    const { error } = await supabase.from('messages').delete().eq('id', message.id)
    if (error) { setError('মেসেজ মুছতে পারেনি: ' + error.message); return }
    setMessages(old => old.filter(m => m.id !== message.id))
    if (message.image_path) {
      await supabase.storage.from(BUCKET).remove([message.image_path])
    }
  }

  function updateDraft(value) {
    setDraft(value)
    channelRef.current?.send({
      type: 'broadcast', event: 'typing',
      payload: { userId: session.user.id, typing: Boolean(value) }
    })
  }

  async function enableNotifications() {
    if (!('Notification' in window)) {
      setError('এই ব্রাউজারে Notification সমর্থিত নয়।')
      return
    }
    const permission = await Notification.requestPermission()
    setNotificationsOn(permission === 'granted')
    if (permission !== 'granted') setError('Browser notification অনুমতি দেওয়া হয়নি।')
  }

  async function logout() {
    await supabase.auth.signOut()
    setMessages([])
    setDraft('')
    setSession(null)
    setError('')
    setPartnerOnline(false)
  }

  if (!configured) return (
    <main className="login-wrap"><section className="login-card">
      <div className="logo"><MessageCircle size={26}/></div>
      <h1>Setup Required</h1>
      <p className="muted">Supabase URL এবং Publishable Key .env ফাইলে বসাও।</p>
    </section></main>
  )

  if (!session) return (
    <main className="login-wrap"><form className="login-card" onSubmit={login}>
      <div className="logo"><Heart size={27} fill="currentColor"/></div>
      <p className="eyebrow">A LITTLE SPACE FOR TWO</p>
      <h1>Our Private Chat</h1>
      <p className="muted intro">শুধু তোমাদের দুজনের ব্যক্তিগত কথোপকথন</p>
      <label>আপনি কে?</label>
      <div className="user-choices">
        {ACCOUNTS.map(account => <button type="button" key={account.key}
          className={selected === account.key ? 'choice active' : 'choice'}
          onClick={() => setSelected(account.key)}>
          {account.label}
          <small>{account.key === 'user1' ? 'প্রথম অ্যাকাউন্ট' : 'দ্বিতীয় অ্যাকাউন্ট'}</small>
        </button>)}
      </div>
      <label htmlFor="password">পাসওয়ার্ড</label>
      <input id="password" type="password" autoComplete="current-password"
        placeholder="আপনার পাসওয়ার্ড লিখুন" value={password}
        onChange={e => setPassword(e.target.value)} required/>
      {error && <p className="error">{error}</p>}
      <button className="primary" type="submit"><LockKeyhole size={17}/> লগইন</button>
      <p className="tiny">একবার লগইন করলে এই ডিভাইসে সেশন চালু থাকবে।</p>
    </form></main>
  )

  return (
    <main className="chat-shell">
      <header className="topbar">
        <div className="brand">
          <div className="avatar"><Heart size={19} fill="currentColor"/></div>
          <div><strong>Our Private Chat</strong><span>{partnerOnline ? 'অনলাইনে আছেন' : 'ব্যক্তিগত কথোপকথন'}</span></div>
        </div>
        <div className="header-actions">
          <button className="icon-btn" onClick={enableNotifications}
            title={notificationsOn ? 'Notification চালু' : 'Notification চালু করুন'}>
            {notificationsOn ? <Bell size={18}/> : <BellOff size={18}/>}
          </button>
          <button className="icon-btn" onClick={logout} title="লগআউট"><LogOut size={19}/></button>
        </div>
      </header>

      <section className="conversation">
        <div className="welcome">
          <div className="welcome-heart"><Heart fill="currentColor"/></div>
          <strong>তোমাদের দুজনের ছোট্ট জগৎ</strong>
          <span>এখান থেকেই কথা শুরু হোক ❤️</span>
        </div>

        {messages.map(message => {
          const mine = message.sender_id === session.user.id
          return <div key={message.id} className={mine ? 'message-row mine' : 'message-row'}>
            <div className="bubble">
              {message.body && <p>{message.body}</p>}
              {message.image_url && <a href={message.image_url} target="_blank" rel="noreferrer">
                <img className="chat-image" src={message.image_url} alt="Shared image"/>
              </a>}
              {!message.image_url && message.image_path && <p className="muted">ছবি লোড হচ্ছে না</p>}
              <div className="meta">
                <time>{new Date(message.created_at).toLocaleTimeString('bn-BD', { hour: 'numeric', minute: '2-digit' })}</time>
                {mine && (message.read_at ? <CheckCheck size={14} className="read"/> : <Check size={14}/>)}
                {mine && <button className="delete-message" onClick={() => deleteMessage(message)} title="মেসেজ মুছুন"><Trash2 size={13}/></button>}
              </div>
            </div>
          </div>
        })}

        {partnerTyping && <div className="typing">{partner.label} লিখছেন...</div>}
        <div ref={bottomRef}/>
      </section>

      <form className="composer" onSubmit={sendMessage}>
        <input ref={fileRef} type="file" accept="image/*" hidden
          onChange={e => sendImage(e.target.files?.[0])}/>
        <button className="attach" type="button" disabled={uploading}
          onClick={() => fileRef.current?.click()} title="ছবি পাঠান">
          <ImagePlus size={20}/>
        </button>
        <input value={draft} onChange={e => updateDraft(e.target.value)}
          placeholder="একটি মেসেজ লিখুন..." aria-label="মেসেজ লিখুন"/>
        <button className="send" type="submit" disabled={!draft.trim() || sending}>
          <Send size={19}/>
        </button>
      </form>

      {uploading && <p className="upload-status">ছবি আপলোড হচ্ছে...</p>}
      {error && <p className="error chat-error">{error}</p>}
      <footer>Made for two <Heart size={12} fill="currentColor"/></footer>
    </main>
  )
}
