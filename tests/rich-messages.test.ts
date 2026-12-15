import { expect, test, vi } from "vitest";
import { formatIssueDone } from "../src/formatters.js";
import { sendMessage, editMessage } from "../src/telegram-api.js";
import { alias, privateTelegram } from "../src/private-policy.js";
import { reportPages } from "../src/rich-messages.js";

const chat = "50001";
const portal = "https://example.com/TEAM";
function report(comment: string) {
  return formatIssueDone({payload:{identifier:"TEAM-1", title:"Пример <test>", comment}} as any,
    {baseUrl:"https://example.com",issuePrefix:"TEAM"});
}

function setup(status: number) {
  const calls: any[] = [];
  const http = privateTelegram({chat,token:"offline-test"},async (url, init) => {
    calls.push({method:String(url).split("/").pop(),...JSON.parse(String(init?.body))});
    if (calls.length === 1 && status !== 200) {
      if (!status) throw Error("offline");
      return Response.json({ok:false,description:"bad request"},{status});
    }
    return Response.json({ok:true,result:{message_id:123}});
  },portal);
  return {calls,ctx:{http,logger:{warn:vi.fn(),error:vi.fn()},metrics:{write:vi.fn()}} as any};
}

test("single silent report retains full text, sections, keyboard and reply anchor", async () => {
  const {calls,ctx} = setup(200);
  const msg = report("Готово.\n## Проверки\n- **Успешно**\n- `пример`\n## Данные\n| A | B |\n| --- | --- |\n| 1 | 2 |\n"+"длинный ".repeat(900)+"конец");
  expect(await sendMessage(ctx,alias,chat,msg.text,{...msg.options,replyToMessageId:14})).toBe(123);
  expect(calls).toHaveLength(1);
  const [m] = calls;
  expect(m.method).toBe("sendRichMessage");
  expect(m.disable_notification).toBe(true);
  expect(m.reply_parameters.message_id).toBe(14);
  expect(m.reply_markup.inline_keyboard[0][0].url).toBe(portal+"/issues/TEAM-1");
  expect(m.text).toBeUndefined();
  expect(m.parse_mode).toBeUndefined();
  expect(m.rich_message.html).not.toContain("<details");
  for (const part of ["Пример &lt;test&gt;", "<h3>Проверки</h3>", "<li><b>Успешно</b></li>", "<code>пример</code>", "<table>", "конец"])
    expect(m.rich_message.html).toContain(part);
});

test("short and damaged comments retain their ordinary rendering", () => {
  for (const s of ["Готово", "## test\n��", ""]) expect(report(s).options.richPages).toBeUndefined();
});

test("raw tags, links and headings inside fenced code never become controls", () => {
  const html = report("## Code\n```html\n## fake\n</details><tg-button>Click</tg-button>\n```\n![photo](https://example.com)\n<img src='x'>").options.richPages![0].html;
  expect(html).toContain("<pre>## fake");
  expect(html).not.toMatch(/<img|<tg-|<h3>fake/);
  expect(html).toContain("&lt;img");
});

test("very long reports continue in numbered silent messages with no missing text", async () => {
  const {ctx,calls} = setup(200);
  const msg = report("a"+"💡".repeat(20000)+"конец");
  await sendMessage(ctx,alias,chat,msg.text,msg.options);
  expect(calls).toHaveLength(2);
  for (const m of calls) {
    expect(m.rich_message.html.length).toBeLessThan(32768);
    expect(m.rich_message.html).not.toMatch(/[\uD800-\uDFFF]/u);
    expect(m.disable_notification).toBe(true);
  }
  expect(calls[1].rich_message.html).toContain("2/2");
  expect(calls[1].rich_message.html).toContain("конец");
  expect(calls.map(m=>m.rich_message.html).join("").match(/💡/gu)).toHaveLength(20000);
  expect(calls[1].reply_parameters.message_id).toBe(123);
  expect(calls[1].reply_markup.inline_keyboard).toBeDefined();
  expect(report("- list\n".repeat(600)).options.richPages![0].html).toContain("<pre>");
  expect(reportPages("Heading","Title","abcdef".repeat(90),10)).toBeUndefined();
});

test.each([400,404,403,0])("fallback only for rejected rich format (%i)", async status => {
  const {ctx,calls} = setup(status);
  const msg = report("## Report\n" + "test ".repeat(100));
  const result = await sendMessage(ctx,alias,chat,msg.text,msg.options);
  const fallback = status === 400 || status === 404;
  expect(result).toBe(fallback ? 123 : null);
  expect(calls).toHaveLength(fallback ? 2 : 1);
  if (fallback) {
    expect(calls[1].method).toBe("sendMessage");
    expect(calls[1].disable_notification).toBe(true);
    expect(calls[1].reply_markup).toEqual(calls[0].reply_markup);
  }
});

test("rich edits retain approved question buttons only", async () => {
  const {ctx,calls} = setup(200);
  await editMessage(ctx,alias,chat,123,"test",{richHtml:"<p>Test</p>",parseMode:"MarkdownV2",
    inlineKeyboard:[[{text:"Choose",callback_data:"qc:o:0:1"},{text:"X",url:"https://example.org"}]]});
  expect(calls[0].rich_message.html).toBe("<p>Test</p>");
  expect(calls[0].reply_markup.inline_keyboard).toEqual([[{text:"Choose",callback_data:"qc:o:0:1"}]]);
});

test("transport blocks rich media, arbitrary markup and inline actions on sends and edits", async () => {
  const {ctx,calls} = setup(200);
  for (const method of ["sendRichMessage","editMessageText"]) {
    for (const rich_message of [{html:"<img src='x'>"}, {html:"<tg-button>Click</tg-button>"}, {html:"x",media:[]}, {markdown:"test"}])
      await expect(ctx.http.fetch("https://api.telegram.org/bot"+alias+"/"+method,
        {method:"POST",body:JSON.stringify({chat_id:chat,rich_message})})).rejects.toThrow();
  }
  expect(calls).toHaveLength(0);
});
