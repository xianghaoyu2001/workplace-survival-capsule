const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const payload = path.resolve(process.argv[2]);
const dataDir = path.resolve(process.argv[3]);
const resultPath = path.resolve(process.argv[4]);
const examplePath = process.argv[5] ? path.resolve(process.argv[5]) : null;
const product = path.join(payload, "resources", "product");
const requestSecret = randomBytes(32).toString("hex");
const adminSecret = randomBytes(21).toString("base64url");
const { start } = require(path.join(payload, "resources", "app", "service.cjs"));

const sampleA = [
  "我先确认这次会议要支持哪项决定，保住数据、结论和风险说明。三页图跨部门借人请苏姐确认，调整上会范围请陈总确认。",
  "任务拆成数字核对、基础页面和可选对比三个部分。小秋负责整理，我负责汇总并在14点检查第一版。",
  "小秋，你手里的素材可能有两种口径。先交两条带原表位置的样例，我陪你核对一次，剩下按同样格式整理。",
  "我会先问苏姐哪一项排期最紧，尊重她组里已有任务，明确可以提供什么支持以及什么时候可以确认。",
  "我先把三份原表与页面上的关键数字逐条核对。对不一致的项标注来源和待确认人，再决定是否上会。",
  "我会对比复用已有模板和临时借设计人两条路径，分别列出占用时间、影响的页数和完成风险。",
  "我按结论、依据、风险和待决定事项的顺序向陈总汇报，附上能追溯的数字来源。",
  "我会请苏姐先确认时间边界。如果不能排设计人，只请她在不影响本组安排时指出可复用的模板。",
  "我提出用同一页上的双栏比较主要决策选项：左栏写已确认结论，右栏写替代方案和成立条件。",
  "既然工具只能复用素材，我会请小秋用已有图表组合两版小样，把新设计项移到会后。",
  "13:40核对关键数字与来源，14:00检查第一版，15:00锁定范围，15:30演练并检查风险页。",
  "交付前由我检查每页的数字、证据来源、责任人和待确认项，每个风险项列出处理时间。",
  "设计支持变动后我改用已有模板完成基本材料，通知小秋按新清单整理，并同步陈总审批边界。",
  "我请陈总指出最担心的结论并展示原数据；证据不足的结论保留待确认标签，给出复核人和时点。",
  "基础材料稳定后，我再考虑做一页选项比较，让会上可以用同一组信息直接作出选择。",
  "增值页只在半小时协作范围内推进。如果到15点仍缺关键材料，就只呈现已经复核的内容。",
];

async function run() {
  const service = await start({ product, dataDir, mode: "offline", apiKey: "", adminSecret, requestSecret });
  const { origin, server, prisma } = service;
  const checks = [];

  async function request(route, options = {}) {
    const headers = { "x-macst-window": requestSecret };
    if (options.admin) headers["x-admin-secret"] = adminSecret;
    if (options.body) headers["Content-Type"] = "application/json";
    return fetch(origin + route, {
      headers, method: options.method ?? (options.body ? "POST" : "GET"),
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
  }

  async function json(route, options) {
    const res = await request(route, options);
    assert(res.ok, `${res.status} ${route}: ${(await res.clone().text()).slice(0, 500)}`);
    return res.json();
  }

  async function responseStream(sessionId, content) {
    const res = await request("/api/assessment/message/stream", { body: { session_id: sessionId, content } });
    assert.equal(res.status, 200);
    assert(res.headers.get("content-type").includes("text/event-stream"));
    const blocks = (await res.text()).split(/\r?\n\r?\n/);
    assert(blocks.some((block) => block.startsWith("event: open")));
    const done = blocks.find((block) => block.startsWith("event: done"));
    assert(done, blocks.at(-2)?.slice(0, 260));
    return { result: JSON.parse(done.split(/\r?\n/)[1].slice("data: ".length)), blocks };
  }

  try {
    const appPaths = ["/", "/scenarios", "/scenarios/A", "/scenarios/B", "/scenarios/C", "/scenarios/D",
      "/scenarios/E", "/framework", "/process", "/about", "/admin", "/admin/scenarios",
      "/admin/scenarios/new", "/admin/records", "/admin/prompts"];
    let entry;
    for (const route of appPaths) {
      const res = await request(route);
      assert.equal(res.status, 200, route);
      const html = await res.text();
      assert(html.includes("MACST"), route);
      if (route === "/") entry = html;
    }
    const script = entry.match(/src="(\/_next\/static\/[^"]+\.js)"/)?.[1];
    const css = entry.match(/href="(\/_next\/static\/[^"]+\.css)"/)?.[1];
    assert(script && css);
    for (const asset of [script, css, "/prism.webp"]) {
      const response = await request(asset);
      assert.equal(response.status, 200, asset);
      assert((await response.arrayBuffer()).byteLength > 1024);
    }
    assert.equal((await fetch(origin + "/api/assessment/scenarios")).status, 403);
    assert.equal((await request("/api/admin/verify")).status, 401);
    assert((await json("/api/admin/verify", { admin: true })).ok);
    checks.push("15 desktop pages, scripts, styles and prism asset. Private loopback and admin password verified.");

    const scenarios = await json("/api/assessment/scenarios");
    assert.equal(scenarios.length, 5);
    assert.equal(scenarios.filter((scenario) => scenario.assessmentVersion).length, 4);
    assert(scenarios.some((scenario) => scenario.id === "handover_review_crisis" && !scenario.assessmentVersion));
    const { definitions } = require(path.join(product, "backend/src/assessment/definitions.js"));
    for (const definition of definitions) {
      const session = await json("/api/assessment/start", {
        body: { scenario_id: definition.scenario_id, nickname: "预设作答示例" },
      });
      let result;
      let sawJudging = false;
      for (let round = 1; round <= 15; round++) {
        const current = await prisma.assessmentSession.findUniqueOrThrow({ where: { id: session.session_id } });
        const state = JSON.parse(current.blackboardState);
        const available = definition.slots.filter((slot) => {
          return slot.required_fact_ids.every((fact) => state.released_facts[fact])
            && !state.slots[slot.slot_id].evidence.some((evidence) => evidence.sufficiency === "sufficient");
        });
        const content = available.slice(0, 2).map((slot) => {
          const answer = definition.scenario_code === "A"
            ? sampleA[Number(slot.display_code.slice(1)) - 1]
            : `我会列清${slot.display_code}对应的具体安排、判断依据和需要确认的人，再同步下一次检查时间。`;
          assert(answer);
          return `【${slot.display_code}】${answer}`;
        }).join("\n") || "我会核对当前任务和最新反馈，按确认后的条件推进。";
        const reply = await responseStream(session.session_id, content);
        result = reply.result;
        assert(reply.blocks.some((block) => block.startsWith("event: speaker")) || result.finished);
        sawJudging ||= reply.blocks.some((block) => block.startsWith("event: judging"));
        if (result.finished) break;
      }
      assert(result?.finished && sawJudging, definition.scenario_code);
      const detail = await json(`/api/assessment/session/${session.session_id}`);
      assert.equal(detail.session.status, "finished");
      const report = detail.report;
      assert.equal(report.report_status, "debug");
      assert.equal(report.mock_generated, true);
      assert.equal(report.total_score, null);
      assert.equal(report.radar_chart_data.length, 8);
      assert.equal(report.dimension_results.length, 8);
      assert(report.dimension_results.every((dimension) => dimension.status === "rated" && Number.isFinite(dimension.score)));
      assert(report.evidence.length >= 16);
      const messages = new Map(detail.messages.filter((item) => item.senderType === "user").map((item) => [item.id, item.content]));
      assert(report.evidence.every((item) => messages.get(item.message_id)?.includes(item.quote)));
      assert.equal((await request(`/report/${session.session_id}`)).status, 200);
      assert.equal((await request(`/chat/${session.session_id}`)).status, 200);
      assert.equal((await json(`/api/admin/sessions/${session.session_id}`, { admin: true })).messages.length, detail.messages.length);
      if (definition.scenario_code === "A" && examplePath) {
        fs.writeFileSync(examplePath, JSON.stringify({
          ...detail,
          session: { ...detail.session, id: "macst-offline-example-a" },
        }, null, 2), "utf8");
      }
      checks.push(`${definition.scenario_code}: ${detail.session.round} turns, SSE, eight mock scores, exact quotes, report and admin replay.`);
    }

    const legacy = await json("/api/assessment/start", { body: { scenario_id: "handover_review_crisis", nickname: "旧版流程核验" } });
    const legacyReply = await json("/api/assessment/message", {
      body: { session_id: legacy.session_id, content: "先核对已有承诺与证据，再和团队排定本周的交付事项。" },
    });
    assert(legacyReply.reply?.content);
    checks.push("Legacy D starts and replies.");

    const custom = await json("/api/admin/scenarios/generate", { admin: true, body: {
      title: "售后交接测试情境", industry: "客户服务", user_role: "值班组长",
      scenario_desc: "两位客户正在等换货进度，同事即将下班，值班组长要核实库存、确认主责并给出更新时间。",
      job_requirements: "先查库存和现有承诺，安排交接和客户更新，超额补偿须主管批准。",
      max_round: 12,
      roles: { leader: { name: "主管", hint: "关注流程" }, coworker: { name: "同事", hint: "即将换班" }, client: { name: "客户", hint: "关注进度" } },
    } });
    assert.equal(custom.generated_by, "template");
    assert.equal(custom.definition.slots.length, 16);
    const item = encodeURIComponent(custom.scenario.id);
    const weights = Object.fromEntries(custom.definition.dimensions.map((dimension, index) => {
      return [dimension.id, index === 0 ? 20 : index === 1 ? 5 : 12.5];
    }));
    await json(`/api/admin/scenarios/${item}/weights`, { admin: true, method: "PUT", body: { mode: "numeric", weights } });
    const doc = await json(`/api/admin/scenarios/${item}/document`, { admin: true });
    assert(doc.filename && doc.markdown.includes("售后交接测试情境"));
    const updatedTitle = "售后交接与进度确认";
    const updatedDoc = doc.markdown.replace("- 场景标题：售后交接测试情境", `- 场景标题：${updatedTitle}`);
    assert.notEqual(updatedDoc, doc.markdown);
    const imported = await json(`/api/admin/scenarios/${item}/document`, { admin: true, body: { markdown: updatedDoc } });
    assert.equal(imported.definition.title, updatedTitle);
    const prompts = await json("/api/admin/prompts", { admin: true });
    assert(prompts.length >= 8);
    assert(Array.isArray(await json("/api/admin/sessions", { admin: true })));
    checks.push("Admin scenario creation, weights, Markdown export/import, prompts and records verified.");

    fs.writeFileSync(resultPath, JSON.stringify({ passed: true, checks }, null, 2), "utf8");
    console.log(JSON.stringify({ passed: true, checks }, null, 2));
  } finally {
    server.closeAllConnections();
    server.close();
    await prisma.$disconnect();
  }
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
