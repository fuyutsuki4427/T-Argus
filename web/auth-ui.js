const esc = (v) =>
  String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')

export function renderAuthShell(root, { roles = [], registrationOpen = true, onSuccess, api }) {
  let mode = 'login'
  let busy = false
  let errorMsg = ''

  const draw = () => {
    const roleCards = roles
      .map((r) => {
        const active = r.enabled && r.id === 'compliance'
        return `<div class="auth-role-card ${r.enabled ? 'is-enabled' : 'is-upcoming'} ${active ? 'is-selected' : ''}">
          <div class="auth-role-top">
            <span class="auth-role-dot"></span>
            <strong>${esc(r.label)}</strong>
            <span class="auth-role-badge">${esc(r.badge)}</span>
          </div>
          <p>${esc(r.description)}</p>
        </div>`
      })
      .join('')

    root.innerHTML = `
      <div class="auth-layout">
        <section class="auth-showcase" aria-label="产品介绍">
          <div class="auth-showcase-bg" aria-hidden="true">
            <svg viewBox="0 0 420 420" fill="none">
              <circle cx="210" cy="210" r="195" stroke="rgba(108,229,189,0.12)" stroke-width="1" />
              <circle cx="210" cy="210" r="140" stroke="rgba(108,229,189,0.16)" stroke-width="1" stroke-dasharray="4 6" />
              <circle cx="210" cy="210" r="85" stroke="rgba(108,229,189,0.22)" stroke-width="1.2" />
              <path d="M210 210L348 72" stroke="rgba(108,229,189,0.34)" stroke-width="1.5" />
            </svg>
          </div>
          <div class="auth-showcase-inner">
            <div class="auth-brand">
              <svg viewBox="0 0 44 44" width="40" height="40" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true">
                <path d="M3 22Q22 -4 41 22Q22 48 3 22Z" />
                <circle cx="22" cy="22" r="8" />
                <path d="M22 22 38 6M11 8a18 18 0 0 1 15-3M33 36a18 18 0 0 1-15 3" stroke="#6ce5bd" />
              </svg>
              <div>
                <div class="auth-brand-name">T-Argus</div>
                <div class="auth-brand-sub">A Hundred Eyes. An Unending Watch.</div>
              </div>
            </div>
            <div class="auth-hero">
              <span class="auth-kicker">海外农机法规合规工作台</span>
              <h1>先看你追踪的法规变了吗，<br />再看全网有什么新动态。</h1>
              <p class="auth-lead">覆盖欧盟 CELLAR、欧亚经济联盟、WTO ePing、OECD 与 ISO 农业机械标准，把冗杂采集流提炼成面向合规认证的一手变动雷达。</p>
            </div>
            <ul class="auth-pillars">
              <li>
                <span class="pillar-mark">01</span>
                <div>
                  <strong>重点法规变动收件箱</strong>
                  <span>自动关联基础法规、合并文本、修订法案、勘误与官方附件更新。</span>
                </div>
              </li>
              <li>
                <span class="pillar-mark">02</span>
                <div>
                  <strong>合规评议与生效倒计时</strong>
                  <span>聚焦评议截止、拟通过与实施过渡节点，临期事项一目了然。</span>
                </div>
              </li>
              <li>
                <span class="pillar-mark">03</span>
                <div>
                  <strong>近一年及自定义历史回溯</strong>
                  <span>默认呈现近一年变动脉络，支持自定义时间段与任意历史版本对比。</span>
                </div>
              </li>
            </ul>
            <div class="auth-roadmap">
              <div class="auth-roadmap-label">工作台开放进度</div>
              <div class="auth-roadmap-pills">
                ${roles
                  .map(
                    (r) =>
                      `<span class="roadmap-pill ${r.enabled ? 'is-live' : ''}"><i></i>${esc(r.label)} · ${esc(r.badge)}</span>`,
                  )
                  .join('')}
              </div>
            </div>
          </div>
        </section>

        <section class="auth-panel" aria-label="账号认证">
          <div class="auth-card">
            <div class="auth-mode-tabs" role="tablist">
              <button type="button" role="tab" aria-selected="${mode === 'login'}" class="${mode === 'login' ? 'active' : ''}" data-auth-mode="login">账号登录</button>
              <button type="button" role="tab" aria-selected="${mode === 'register'}" class="${mode === 'register' ? 'active' : ''}" data-auth-mode="register">邀请码注册</button>
            </div>

            ${errorMsg ? `<div class="auth-alert" role="alert">${esc(errorMsg)}</div>` : ''}

            ${
              mode === 'login'
                ? `<form id="auth-login-form" class="auth-form" novalidate>
                    <div class="auth-form-head">
                      <h2>欢迎回来</h2>
                      <p>使用你的 T-Argus 账号登录合规追踪工作台。</p>
                    </div>
                    <label class="auth-field">
                      <span>用户名</span>
                      <input id="login-username" name="username" type="text" autocomplete="username" placeholder="例如 zhangsan 或 argus" required />
                    </label>
                    <label class="auth-field">
                      <span>密码</span>
                      <div class="auth-secret-wrap">
                        <input id="login-password" name="password" type="password" autocomplete="current-password" placeholder="请输入登录密码" required />
                        <button type="button" class="auth-eye" data-toggle-secret="login-password">显示</button>
                      </div>
                    </label>
                    <button type="submit" class="auth-submit primary" ${busy ? 'disabled' : ''}>${busy ? '登录中…' : '登录工作台'}</button>
                    ${
                      registrationOpen
                        ? `<p class="auth-foot-tip">还没有账号？<button type="button" class="auth-link-btn" data-auth-mode="register">凭邀请码实名注册 →</button></p>`
                        : `<p class="auth-foot-tip">当前未开放自助注册，如需开通请联系管理员。</p>`
                    }
                  </form>`
                : !registrationOpen
                  ? `<div class="auth-closed">
                      <h2>自助注册已暂停</h2>
                      <p>管理员当前已关闭新用户注册。如需加入，请联系管理员开放注册或提供协助。</p>
                      <button type="button" class="auth-submit" data-auth-mode="login">返回登录</button>
                    </div>`
                  : `<form id="auth-register-form" class="auth-form" novalidate>
                      <div class="auth-form-head">
                        <h2>实名注册新账号</h2>
                        <p>请填写真实姓名与团队邀请码，便于后台审核与合规协作。</p>
                      </div>
                      <div class="auth-grid-2">
                        <label class="auth-field">
                          <span>真实姓名 <em class="req">*</em></span>
                          <input id="reg-realname" name="realName" type="text" autocomplete="name" maxlength="40" placeholder="请输入真实姓名" required />
                        </label>
                        <label class="auth-field">
                          <span>所属部门 <em class="opt">选填</em></span>
                          <input id="reg-dept" name="department" type="text" maxlength="60" placeholder="如：合规认证部" />
                        </label>
                      </div>
                      <label class="auth-field">
                        <span>登录用户名 <em class="req">*</em></span>
                        <input id="reg-username" name="username" type="text" autocomplete="username" maxlength="32" placeholder="2–32 位字母、数字、点或下划线" required />
                      </label>
                      <div class="auth-grid-2">
                        <label class="auth-field">
                          <span>登录密码 <em class="req">*</em></span>
                          <div class="auth-secret-wrap">
                            <input id="reg-password" name="password" type="password" autocomplete="new-password" minlength="8" maxlength="128" placeholder="至少 8 位" required />
                            <button type="button" class="auth-eye" data-toggle-secret="reg-password">显示</button>
                          </div>
                        </label>
                        <label class="auth-field">
                          <span>确认密码 <em class="req">*</em></span>
                          <input id="reg-password2" name="password2" type="password" autocomplete="new-password" minlength="8" maxlength="128" placeholder="再次输入密码" required />
                        </label>
                      </div>
                      <label class="auth-field">
                        <span>注册邀请码 <em class="req">*</em></span>
                        <div class="auth-secret-wrap">
                          <input id="reg-invite" name="inviteCode" type="password" autocomplete="off" placeholder="请输入团队发放的邀请码" required />
                          <button type="button" class="auth-eye" data-toggle-secret="reg-invite">显示</button>
                        </div>
                      </label>
                      <div class="auth-field">
                        <span>工作台方向</span>
                        <div class="auth-roles-grid">${roleCards}</div>
                      </div>
                      <button type="submit" class="auth-submit primary" ${busy ? 'disabled' : ''}>${busy ? '正在创建账号…' : '完成实名注册并进入'}</button>
                      <p class="auth-foot-tip">已有账号？<button type="button" class="auth-link-btn" data-auth-mode="login">直接登录</button></p>
                    </form>`
            }
          </div>
          <p class="auth-legal">仅供工程与合规筛查参考，正式法规适用性请以官方发布文本为准。</p>
        </section>
      </div>
    `

    root.querySelectorAll('[data-auth-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (busy) return
        mode = btn.dataset.authMode
        errorMsg = ''
        draw()
      })
    })

    root.querySelectorAll('[data-toggle-secret]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = root.querySelector('#' + btn.dataset.toggleSecret)
        if (!input) return
        const show = input.type === 'password'
        input.type = show ? 'text' : 'password'
        btn.textContent = show ? '隐藏' : '显示'
      })
    })

    const loginForm = root.querySelector('#auth-login-form')
    if (loginForm) {
      loginForm.addEventListener('submit', async (ev) => {
        ev.preventDefault()
        if (busy) return
        const username = root.querySelector('#login-username').value.trim()
        const password = root.querySelector('#login-password').value
        if (!username || !password) {
          errorMsg = '请输入用户名和密码'
          draw()
          return
        }
        busy = true
        errorMsg = ''
        draw()
        try {
          const res = await api('auth/login', { username, password })
          await onSuccess(res.user)
        } catch (err) {
          busy = false
          errorMsg = err?.message || '登录失败，请检查用户名与密码'
          draw()
          const u = root.querySelector('#login-username')
          if (u) u.value = username
        }
      })
    }

    const regForm = root.querySelector('#auth-register-form')
    if (regForm) {
      regForm.addEventListener('submit', async (ev) => {
        ev.preventDefault()
        if (busy) return
        const vals = {
          realName: root.querySelector('#reg-realname').value.trim(),
          department: root.querySelector('#reg-dept').value.trim(),
          username: root.querySelector('#reg-username').value.trim(),
          password: root.querySelector('#reg-password').value,
          password2: root.querySelector('#reg-password2').value,
          inviteCode: root.querySelector('#reg-invite').value.trim(),
        }
        const fail = (msg) => {
          errorMsg = msg
          draw()
          if (root.querySelector('#reg-realname')) root.querySelector('#reg-realname').value = vals.realName
          if (root.querySelector('#reg-dept')) root.querySelector('#reg-dept').value = vals.department
          if (root.querySelector('#reg-username')) root.querySelector('#reg-username').value = vals.username
        }
        if (vals.realName.length < 2) return fail('请填写真实姓名（至少 2 个字符）')
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,31}$/.test(vals.username))
          return fail('用户名需为 2–32 位字母、数字、点、下划线或连字符')
        if (vals.password.length < 8) return fail('密码长度需至少 8 位')
        if (vals.password !== vals.password2) return fail('两次输入的密码不一致')
        if (!vals.inviteCode) return fail('请填写注册邀请码')
        busy = true
        errorMsg = ''
        draw()
        try {
          const res = await api('auth/register', {
            realName: vals.realName,
            department: vals.department,
            username: vals.username,
            password: vals.password,
            inviteCode: vals.inviteCode,
            focusRole: 'compliance',
          })
          await onSuccess(res.user, true)
        } catch (err) {
          busy = false
          fail(err?.message || '注册失败，请检查填写内容与邀请码')
        }
      })
    }
  }

  draw()
}
