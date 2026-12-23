(() => {
  const accountKey='android-account';
  const account=JSON.parse(localStorage.getItem(accountKey)||'{}');
  let dialog, leaving=false;
  function reset(){
    leaving=true;
    localStorage.removeItem(accountKey);
    window.FocusBridge?.schedule(0);
    location.reload();
  }
  async function post(path,data){
    return fetch(path,{method:'POST',headers:{'content-type':'application/json'},
      redirect:'error',credentials:'omit',signal:AbortSignal.timeout(130000),body:JSON.stringify(data)});
  }
  function open(){
    if(!dialog.open)dialog.showModal();
  }
  window.SozAndroid={
    ...account,open,
    timer(end){ window.FocusBridge?.schedule(end||0) },
    async request(path,data){
      const response=await post(path,{...data,mobileSession:account.session});
      if(!leaving && (response.status===401||response.status===403)){
        localStorage.removeItem('android-guest');
        reset();
      }
      return response;
    },
    profile(){
      return '<section class="card">'+(account.session?
        '<b>Telegram · '+Number(account.id)+'</b><button data-logout>Выйти из аккаунта</button>':
        '<b>Гостевой профиль</b><span class="mute">Задачи хранятся на телефоне отдельно от аккаунта Telegram.</span><button class="pri" data-login>Войти через Telegram</button>')+
        '<button class="lnk" data-link="/privacy">Конфиденциальность</button></section>';
    },
    async logout(){
      if(working())return alert('Подожди завершения текущего действия.');
      if(!confirm('Выйти из аккаунта и удалить его локальную копию? Данные в Telegram останутся.'))return;
      await queue(doPush);
      if(dirty)return alert('Остались несохранённые изменения. Проверь интернет и повтори выход.');
      try{
        const r=await post('/api/android/logout',{mobileSession:account.session});
        if(!r.ok && r.status!==401)throw Error();
        for(const k of Object.keys(localStorage))if(k===storageKey||k.startsWith(storageKey+'_'))localStorage.removeItem(k);
        localStorage.removeItem('android-guest');
        reset();
      }catch{alert('Не удалось выйти. Проверь интернет или отправь /android_off боту.')}
    },
    back(){
      if(dialog.open){dialog.close();return true}
      if(tab==='today'||tab==='intro')return false;
      document.querySelector('[data-tab="today"]').click();
      return true;
    }
  };
  document.addEventListener('DOMContentLoaded',()=>{
    dialog=document.createElement('dialog');
    dialog.id='welcome';
    dialog.setAttribute('aria-labelledby','welcome-title');
    dialog.innerHTML=`
      <form>
        <div class="sky" aria-hidden="true"><div class="emblem"></div></div>
        <h1 id="welcome-title">Созвездие</h1>
        <p>Назови цель. ИИ-наставник разложит её на шаги и составит план на сегодня.</p>
        <section>
          <label for="code">Вход через Telegram</label>
          <p>Отправь <strong>/android</strong> боту <strong>@sozvezdieap_bot</strong> и скопируй код.</p>
          <button type="button" id="bot" autofocus>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21.8 4.1 18.5 20c-.2 1.1-.9 1.3-1.8.8L10 15.9c-.5-.4-.4-.8 0-1.2l7.2-7c.5-.5.2-.6-.3-.3L7.2 13.6c-.5.3-1 .4-1.6.2L2 12.6c-1.3-.5-1.1-1.1-.1-1.5l18.3-7.9c1-.4 1.8-.1 1.6.9Z"/></svg>
            Открыть бота
          </button>
          <input id="code" placeholder="Одноразовый код" aria-label="Одноразовый код" maxlength="48" autocomplete="off" autocapitalize="off" spellcheck="false" required>
          <p role="alert" hidden style="color:#ffaaaa"></p>
          <button class="pri">Войти</button>
        </section>
        <button type="button" id="guest">Продолжить без входа</button>
      </form>`;
    // Keep the decorative emblem separate from the live progress canvas.
    const decorate=()=>{
      const empty=document.querySelector('#app canvas#core');
      if(empty && !preview && !total())empty.classList.add('first-light');
    };
    new MutationObserver(decorate).observe(document.getElementById('app'),{childList:true});
    decorate();
    document.body.append(dialog);
    dialog.querySelector('#bot').onclick=()=>location.assign('https://t.me/sozvezdieap_bot');
    dialog.querySelector('#guest').onclick=()=>{localStorage.setItem('android-guest','1');dialog.close()};
    dialog.onclose=()=>localStorage.setItem('android-guest','1');
    dialog.querySelector('form').onsubmit=async event=>{
      event.preventDefault();
      event.stopPropagation();
      const error=dialog.querySelector('[role=alert]'),submit=dialog.querySelector('.pri');
      if(submit.disabled)return;
      submit.disabled=true;
      error.hidden=true;
      try{
        const code=dialog.querySelector('input').value.trim();
        const r=await post('/api/android/login',{code});
        if(r.status===401)throw Error('code');
        if(!r.ok)throw Error();
        const login=await r.json();
        if(!login.session||!login.id)throw Error();
        const key='szv1:'+login.id;
        if(!localStorage.getItem(key+'_dirty')){
          const state=await post('/api/state',{mobileSession:login.session,rev:0});
          if(!state.ok)throw Error();
          const snapshot=await state.json();
          if(snapshot.data)localStorage.setItem(key,snapshot.data);
          else localStorage.removeItem(key);
          localStorage.setItem(key+'_rev',String(snapshot.rev));
        }
        localStorage.setItem(accountKey,JSON.stringify(login));
        localStorage.removeItem('android-guest');
        location.reload();
      }catch(e){
        error.hidden=false;
        error.textContent=e.message==='code'?'Код неверный или устарел. Отправь /android ещё раз.':'Не удалось подключиться. Проверь интернет и запроси новый код.';
      }finally{submit.disabled=false}
    };
    if(!account.session&&!localStorage.getItem('android-guest'))open();
  });
})();
