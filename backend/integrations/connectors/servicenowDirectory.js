// ==========================================
// ServiceNow — 사람·팀 조회 (디렉터리)
//
//   "인프라팀이 누구예요?" 같은 질문에 답하려면 두 가지가 필요하다.
//     · 묻는 사람이 IT 담당자인가 (역할·그룹)
//     · 그 팀의 연락 창구는 무엇인가 (그룹 레코드)
//
//   지금은 ServiceNow 가 그 기준이지만, 고객사에 IAM 솔루션이 있으면 그쪽이 사실에 가깝다.
//   그래서 이 파일은 "디렉터리 제공자" 한 벌을 구현할 뿐이고,
//   어느 시스템을 기준으로 삼을지는 backend/directory 가 관리자 설정에서 고른다.
// ==========================================
const { clip } = require("../http");

module.exports = function buildDirectory(h) {
  const { table, q, base } = h;

  /** 이 사람이 누구인가 — 역할과 소속 그룹 (본인에 대한 조회라 통합 계정으로 본다) */
  async function person(ctx, { email }) {
    const users = await table(ctx, "sys_user", {
      query: `email=${q(email)}^active=true`,
      fields: "sys_id,name,user_name,email,title,department",
      limit: 1,
      displayValue: true,
      asService: true,
      action: "person lookup",
    });
    if (!users.length) return null;
    const user = users[0];

    const [roleRows, groupRows] = await Promise.all([
      table(ctx, "sys_user_has_role", {
        query: `user=${user.sys_id}`,
        fields: "role",
        limit: 100,
        displayValue: true,
        asService: true,
        action: "role lookup",
      }),
      table(ctx, "sys_user_grmember", {
        query: `user=${user.sys_id}`,
        fields: "group",
        limit: 100,
        displayValue: true,
        asService: true,
        action: "group membership lookup",
      }),
    ]);

    return {
      name: user.name,
      userName: user.user_name,
      email: user.email,
      title: user.title || null,
      department: user.department || null,
      roles: roleRows.map((r) => String(r.role || "").trim()).filter(Boolean),
      groups: groupRows.map((r) => String(r.group || "").trim()).filter(Boolean),
    };
  }

  /** 팀 하나 — 연락 창구와 (요청하면) 구성원 */
  async function team(ctx, { name, withMembers = false }) {
    const wanted = q(name);
    let rows = await table(ctx, "sys_user_group", {
      query: `active=true^name=${wanted}`,
      fields: "sys_id,name,description,email,manager,parent,type",
      limit: 1,
      displayValue: true,
      asService: true,
      action: "team lookup",
    });
    if (!rows.length) {
      rows = await table(ctx, "sys_user_group", {
        query: `active=true^nameLIKE${wanted}`,
        fields: "sys_id,name,description,email,manager,parent,type",
        limit: 5,
        displayValue: true,
        asService: true,
        action: "team lookup",
      });
    }
    if (!rows.length) return null;

    // 이름이 비슷한 팀이 여럿이면 고르라고 돌려준다 — 넘겨짚지 않는다
    if (rows.length > 1) {
      return { ambiguous: rows.map((r) => ({ name: r.name, description: clip(r.description, 120) || null })) };
    }

    const record = rows[0];
    const found = {
      name: record.name,
      description: clip(record.description, 400) || null,
      email: record.email || null,
      manager: record.manager || null,
      url: `${base(ctx)}/nav_to.do?uri=${encodeURIComponent(`sys_user_group.do?sys_id=${record.sys_id}`)}`,
    };
    if (!withMembers) return found;

    // 이름만 주면 "그래서 이메일은?" 을 한 번 더 묻게 된다 — 참조 필드를 한 번에 따라간다(dot-walking)
    const members = await table(ctx, "sys_user_grmember", {
      query: `group=${record.sys_id}^user.active=true`,
      fields: "user.name,user.email,user.title",
      limit: 50,
      displayValue: true,
      asService: true,
      action: "team member lookup",
    });
    found.members = members
      .map((m) => ({ name: String(m["user.name"] || "").trim(), email: m["user.email"] || null, title: m["user.title"] || null }))
      .filter((m) => m.name);
    return found;
  }

  return { person, team };
};
