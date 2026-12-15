import { expect, test, vi } from "vitest";
import { senderLabel, signIssue, withSender } from "../src/sender.js";
import { formatIssueDone } from "../src/formatters.js";

test("the actual reviewer is visible on each page, fallback and silent report", async () => {
  const get=vi.fn(async()=>({name:"Reviewer <A> & B",companyId:"one"}));
  const event:any={actorType:"agent",actorId:"other",companyId:"one",eventType:"issue.updated",
    payload:{identifier:"TEAM-1",title:"Test",comment:"test ".repeat(7000),_noteAuthorId:"reviewer",assigneeAgentId:"lead"}};
  const msg=formatIssueDone(event);
  await signIssue({agents:{get}} as any,event,msg);
  expect(get).toHaveBeenCalledWith("reviewer","one");
  expect(msg.options.disableNotification).toBe(true);
  expect(msg.text).toMatch(/^\*🤖 Reviewer/);
  expect(msg.options.richPages).toHaveLength(2);
  for(const page of msg.options.richPages!){
    expect(page.html).toMatch(/^<p><b>🤖 Reviewer &lt;A&gt; &amp; B<\/b><\/p>/);
    expect(page.plain).toMatch(/^🤖 Reviewer <A> & B/);
  }
});

test("unattributed and board comments do not inherit an assignee or the closing actor",async()=>{
  const get=vi.fn(async()=>({name:"Agent"}));
  for(const event of [{actorType:"system",payload:{assigneeAgentId:"a"}},
     {actorType:"agent",actorId:"b",payload:{_noteAuthorId:null,assigneeAgentId:"a"}}]){
    const msg={text:"Issue",options:{}};
    await signIssue({agents:{get}} as any,event as any,msg);
    expect(msg.text).toBe("📎 Paperclip\nIssue");
  }
  expect(get).not.toHaveBeenCalled();
});

test("uses event actor for issue changes and fails closed on company mismatch or lookup failure",async()=>{
  const get=vi.fn().mockResolvedValueOnce({name:"Agent_1",companyId:"A"})
    .mockResolvedValueOnce({name:"Wrong",companyId:"B"}).mockRejectedValueOnce(Error("offline"));
  const ctx={agents:{get}} as any;
  const msg={text:"Done",options:{}};
  await signIssue(ctx,{companyId:"A",actorType:"agent",actorId:"actor",payload:{}} as any,msg);
  expect(get).toHaveBeenCalledWith("actor","A");
  expect(msg.text).toBe("🤖 Agent_1\nDone");
  for(let n=0;n<2;n++)expect(await senderLabel(ctx,"A","x")).toBe("📎 Paperclip");
  expect(withSender("<a>", "", "HTML")).toBe("<b>&lt;a&gt;</b>");
  expect(withSender("Lead_1","body","MarkdownV2")).toBe("*Lead\\_1*\nbody");
});
