const esc = (v) =>
  String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')

const DOMAIN_OPTIONS = [
  { id: 'tractor', label: '拖拉机' },
  { id: 'harvester', label: '收获机' },
  { id: 'implement', label: '农机具' },
]

const SOURCE_OPTIONS = [
  { id: 'EU', label: '欧盟 EU' },
  { id: 'EAEU', label: '欧亚 EAEU' },
  { id: 'WTO', label: 'WTO 通报' },
  { id: 'OECD', label: 'OECD' },
  { id: 'ISO', label: 'ISO 标准' },
  { id: 'SC19', label: 'ISO SC 19 农业电子' },
]

export function renderAdminUsersView(container, data, { currentUser, date, relPast }) {
  const { users = [], registrationOpen = false, hasCustomInviteCode = false, roles = [] } = data || {}
  const activeCount = users.filter((u) => u.active).length
  const memberCount = users.filter((u) => u.systemRole !== 'admin').length

  container.innerHTML = `
    <div class="admin-users-wrap">
      <div class="page-head-clean">
        <div>
          <span class="role-kicker">管理员后台</span>
          <h1>注册成员与邀请码管理</h1>
          <p>查看所有实名注册成员、活跃状态与追踪情况，管理团队注册开关与邀请码，并为研发/市场方向提前做角色筹备。</p>
        </div>
        <div class="deadlines-kpis">
          <div class="mini-stat"><span>全部账号</span><strong>${users.length}</strong></div>
          <div class="mini-stat"><span>活跃成员</span><strong>${activeCount}</strong></div>
          <div class="mini-stat"><span>邀请注册人数</span><strong>${memberCount}</strong></div>
        </div>
      </div>

      <section class="card invite-card">
        <div class="invite-head">
          <div>
            <h3>注册策略与邀请码</h3>
            <p class="muted-note">
              当前邀请码来源：<strong>${hasCustomInviteCode ? '管理员自定义邀请码' : '初始环境变量 ARGUS_PASSWORD（默认）'}</strong>
              · 自助注册强制要求填写真实姓名，且当前仅开放「合规认证」方向注册。
            </p>
            ${
              !hasCustomInviteCode
                ? '<p class="warn invite-warn">安全建议：初始邀请码与首个管理员默认密码关联，建议首批成员注册完成后及时修改管理员密码或更换独立邀请码。</p>'
                : ''
            }
          </div>
          <div class="invite-status-actions">
            <span class="badge ${registrationOpen ? 'ok' : 'red'}">${registrationOpen ? '开放注册中' : '已暂停注册'}</span>
            <button type="button" id="btn-toggle-registration" data-reg-open="${registrationOpen ? '0' : '1'}">${registrationOpen ? '暂停自助注册' : '开放自助注册'}</button>
          </div>
        </div>
        <form id="invite-rotate-form" class="invite-form">
          <input id="new-invite-code" type="password" minlength="8" maxlength="128" placeholder="输入新的团队邀请码（8–128 位）" autocomplete="off" />
          <button type="submit" class="primary-soft">更新邀请码</button>
          ${hasCustomInviteCode ? '<button type="button" id="btn-reset-invite" class="ghost-btn">恢复默认邀请码</button>' : ''}
        </form>
      </section>

      <section class="card users-table-card">
        <div class="users-table-head">
          <h3>已注册账号明细（实名台账）</h3>
          <span class="muted-note">管理员可为试点成员预分配「研发技术 / 产品与市场」方向，便于后续灰度开放。</span>
        </div>
        <div class="table-scroll">
          <table class="users-table">
            <thead>
              <tr>
                <th>真实姓名</th>
                <th>用户名</th>
                <th>部门</th>
                <th>权限</th>
                <th>岗位方向</th>
                <th>追踪 / 复核</th>
                <th>注册时间</th>
                <th>最近登录</th>
                <th>状态与操作</th>
              </tr>
            </thead>
            <tbody>
              ${users
                .map((u) => {
                  const isSelfOrRoot = u.id === currentUser.id || u.username.toLowerCase() === 'argus'
                  return `<tr class="${u.active ? '' : 'is-disabled-row'}">
                    <td><strong>${esc(u.realName)}</strong></td>
                    <td><code>${esc(u.username)}</code></td>
                    <td>${esc(u.department || '—')}</td>
                    <td><span class="badge ${u.systemRole === 'admin' ? 'blue' : ''}">${u.systemRole === 'admin' ? '管理员' : '成员'}</span></td>
                    <td>
                      <select class="user-role-select" data-admin-role-uid="${u.id}" aria-label="调整 ${esc(u.realName)} 的岗位方向">
                        ${roles
                          .map(
                            (r) =>
                              `<option value="${esc(r.id)}" ${u.focusRole === r.id ? 'selected' : ''}>${esc(r.label)}${r.enabled ? '' : '（筹备中）'}</option>`,
                          )
                          .join('')}
                      </select>
                    </td>
                    <td>${u.watchlistCount} 项追踪 / ${u.reviewCount} 条复核</td>
                    <td title="${esc(date(u.createdAt))}">${esc(date(u.createdAt).slice(0, 16))}</td>
                    <td title="${esc(date(u.lastLoginAt))}">${u.lastLoginAt ? esc(relPast(u.lastLoginAt)) : '从未'}</td>
                    <td>
                      <div class="user-row-ops">
                        <span class="badge ${u.active ? 'ok' : 'red'}">${u.active ? '正常' : '已停用'}</span>
                        ${
                          isSelfOrRoot
                            ? '<span class="muted-note">受保护</span>'
                            : `<button type="button" class="ghost-btn ${u.active ? 'danger-text' : ''}" data-admin-toggle-uid="${u.id}" data-admin-active="${u.active ? '0' : '1'}">${u.active ? '停用' : '启用'}</button>`
                        }
                      </div>
                    </td>
                  </tr>`
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  `
}

export function renderProfileView(container, { user, roles = [], localDevBypass = false }) {
  const selDomains = new Set(user.domains || [])
  const selSources = new Set(user.sources || [])
  const isAdmin = user.systemRole === 'admin'

  container.innerHTML = `
    <div class="profile-wrap">
      <div class="page-head-clean">
        <div>
          <span class="role-kicker">个人中心</span>
          <h1>关注偏好与账号安全</h1>
          <p>调整你关注的农机装备和法规体系，首页「其他法规更新」与「合规节点」会自动按你的范围优先排序。</p>
        </div>
      </div>

      <div class="profile-grid">
        <form id="profile-form" class="card profile-card">
          <h3>个人信息与关注范围</h3>
          <div class="auth-grid-2">
            <label class="auth-field">
              <span>真实姓名</span>
              <input id="prof-realname" type="text" value="${esc(user.realName)}" maxlength="40" required />
            </label>
            <label class="auth-field">
              <span>所属部门</span>
              <input id="prof-dept" type="text" value="${esc(user.department || '')}" maxlength="60" placeholder="如：合规认证部" />
            </label>
          </div>
          <div class="profile-block">
            <span class="field-title">关注装备类型</span>
            <div class="check-pills">
              ${DOMAIN_OPTIONS.map(
                (d) =>
                  `<label class="check-pill"><input type="checkbox" name="prof-domain" value="${d.id}" ${selDomains.has(d.id) ? 'checked' : ''} /><span>${d.label}</span></label>`,
              ).join('')}
            </div>
          </div>
          <div class="profile-block">
            <span class="field-title">关注法规来源</span>
            <div class="check-pills">
              ${SOURCE_OPTIONS.map(
                (s) =>
                  `<label class="check-pill"><input type="checkbox" name="prof-source" value="${s.id}" ${selSources.has(s.id) ? 'checked' : ''} /><span>${s.label}</span></label>`,
              ).join('')}
            </div>
          </div>
          <div class="profile-block">
            <span class="field-title">岗位工作台方向</span>
            <div class="profile-roles">
              ${roles
                .map((r) => {
                  const canPick = r.enabled || isAdmin
                  const checked = user.focusRole === r.id
                  return `<label class="profile-role-item ${checked ? 'is-selected' : ''} ${canPick ? '' : 'is-disabled'}">
                    <input type="radio" name="prof-role" value="${esc(r.id)}" ${checked ? 'checked' : ''} ${canPick ? '' : 'disabled'} />
                    <div>
                      <div class="row-compact"><strong>${esc(r.label)}</strong><span class="auth-role-badge">${esc(r.badge)}</span></div>
                      <small>${esc(r.description)}</small>
                    </div>
                  </label>`
                })
                .join('')}
            </div>
          </div>
          <div class="profile-actions">
            <button type="submit" class="primary">保存偏好设置</button>
          </div>
        </form>

        <form id="password-form" class="card profile-card">
          <h3>修改登录密码</h3>
          <p class="muted-note">登录账号：<code>${esc(user.username)}</code>${user.systemRole === 'admin' ? '（管理员）' : ''}</p>
          ${
            localDevBypass && user.username.toLowerCase() === 'argus'
              ? '<p class="muted-note">当前处于本地免密开发模式，无需填写当前密码。</p>'
              : `<label class="auth-field">
                  <span>当前密码</span>
                  <input id="pw-current" type="password" autocomplete="current-password" required />
                </label>`
          }
          <label class="auth-field">
            <span>新密码（至少 8 位）</span>
            <input id="pw-new" type="password" autocomplete="new-password" minlength="8" maxlength="128" required />
          </label>
          <label class="auth-field">
            <span>确认新密码</span>
            <input id="pw-confirm" type="password" autocomplete="new-password" minlength="8" maxlength="128" required />
          </label>
          <div class="profile-actions">
            <button type="submit" class="primary-soft">更新密码</button>
          </div>
        </form>
      </div>
    </div>
  `
}
