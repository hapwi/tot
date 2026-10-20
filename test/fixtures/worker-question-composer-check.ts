// Run in the isolated /?native fixture, never against a live chat.
export async function checkQuestionComposerBoundary() {
  if (location.port !== "5187" || !location.search.includes("native"))
    throw Error("Open the isolated native fixture.");
  const results: string[] = [];
  const tick = () =>
    new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const find = <T extends Element>(selector: string) => {
    const element = document.querySelector<T>(selector);
    if (!element) throw Error(`Missing ${selector}`);
    return element;
  };
  const assert = (ok: boolean, message: string) => {
    if (!ok) throw Error(`FAIL ${message}`);
    results.push(`PASS ${message}`);
  };
  const button = (text: string) =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent === text,
    )!;
  const count = () => find<HTMLOutputElement>('[aria-label="Main submissions"]').textContent;
  const composer = find<HTMLElement>('[data-testid="composer-editor"]');
  const mainDraft = composer.textContent;
  const initialCount = count();
  assert(!document.querySelector("form form"), "question and composer forms are siblings");
  const combine = document.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (combine?.checked) {
    combine.click();
    await tick();
  }
  const answer = find<HTMLTextAreaElement>("textarea");
  answer.scrollIntoView({ block: "center" });
  const tap = new PointerEvent("pointerdown", { bubbles: true, cancelable: true });
  answer.dispatchEvent(tap);
  if (!tap.defaultPrevented) answer.focus();
  await tick();
  assert(
    document.activeElement === answer &&
      find<HTMLElement>("[data-fixture-composer]").dataset.focused === "false",
    "answer tap keeps focus without expanding composer",
  );
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  set.call(answer, "Independent answer\nSecond line");
  answer.dispatchEvent(new Event("input", { bubbles: true }));
  await tick();
  find<HTMLButtonElement>('[aria-label="Minimize question"]').click();
  await tick();
  assert(count() === initialCount, "minimize does not send the main draft");
  find<HTMLButtonElement>('[aria-label="Show question"]').click();
  await tick();
  assert(
    find<HTMLTextAreaElement>("textarea").value === "Independent answer\nSecond line",
    "answer draft survives minimize",
  );
  button("Continue").click();
  await tick();
  assert(
    document.activeElement?.tagName === "LEGEND" && count() === initialCount,
    "answer navigation stays independent",
  );
  const choice = find<HTMLInputElement>('input[type="checkbox"]');
  if (!choice.checked) choice.click();
  await tick();
  button("Continue").click();
  await tick();
  const response = find<HTMLSelectElement>('[aria-label="Fixture response"]');
  response.value = "error";
  response.dispatchEvent(new Event("change", { bubbles: true }));
  await tick();
  button("Send answer").click();
  await tick();
  assert(
    button("Sending answer…")?.disabled === true && count() === initialCount,
    "sending answer never submits composer",
  );
  await new Promise((resolve) => setTimeout(resolve, 1300));
  await tick();
  assert(
    !!document.querySelector('[role="alert"]') && button("Send answer").disabled,
    "unverified error retains answer and requires recheck",
  );
  button("Check again").click();
  await tick();
  assert(!button("Send answer").disabled, "verified retry becomes available");
  response.value = "success";
  response.dispatchEvent(new Event("change", { bubbles: true }));
  await tick();
  button("Send answer").click();
  await new Promise((resolve) => setTimeout(resolve, 1300));
  await tick();
  const payload = JSON.parse(
    find<HTMLOutputElement>('[aria-label="Synthetic answer payload"]').textContent!,
  );
  assert(
    payload.key === "fixture:worker:request" &&
      payload.schemaHash === "synthetic-schema" &&
      payload.answers.choice === "Independent answer\nSecond line",
    "answer retains request identity and exact custom payload",
  );
  assert(
    !document.querySelector("[data-question-card]") &&
      !document.body.textContent?.includes("Answer sent"),
    "confirmed answer removes card without redundant status",
  );
  assert(
    composer.isConnected && composer.textContent === mainDraft && count() === initialCount,
    "same composer and main draft survive answer lifecycle",
  );
  document.querySelector<HTMLButtonElement>('[aria-label="Expand composer"]')?.click();
  composer.focus();
  await tick();
  assert(
    find<HTMLElement>("[data-fixture-composer]").dataset.focused === "true",
    "main composer still expands on focus",
  );
  (button("Send main draft") ?? find<HTMLButtonElement>('[aria-label="Submit message"]')).click();
  await tick();
  assert(Number(count()) === Number(initialCount) + 1, "main form still submits independently");
  return results;
}

export async function checkMixedQuestionAnswer() {
  if (location.port !== "5187" || !location.search.includes("native"))
    throw Error("Open the isolated native fixture.");
  const tick = () =>
    new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const results: string[] = [];
  const assert = (ok: boolean, label: string) => {
    if (!ok) throw Error(label);
    results.push(label);
  };
  const button = (text: string) =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent === text,
    )!;
  const count = document.querySelector('[aria-label="Main submissions"]')!.textContent;
  const draft = document.querySelector('[data-testid="composer-editor"]')!.textContent;
  const choice = document.querySelector<HTMLInputElement>('input[type="radio"]')!;
  choice.click();
  await tick();
  const combined = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  if (!combined.checked) combined.click();
  await tick();
  const text = document.querySelector<HTMLTextAreaElement>("textarea")!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
    text,
    "Keep the action visible.\nPreserve the draft.",
  );
  text.dispatchEvent(new Event("input", { bubbles: true }));
  await tick();
  assert(choice.checked, "typing an explanation retains the selected provider value");
  button("Continue").click();
  await tick();
  assert(
    !document.querySelector("textarea") && !document.body.textContent?.includes("Add explanation"),
    "choice-only schema offers no custom or combined control",
  );
  const multi = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  if (!multi.checked) multi.click();
  await tick();
  button("Continue").click();
  await tick();
  const response = document.querySelector<HTMLSelectElement>('[aria-label="Fixture response"]')!;
  response.value = "error";
  response.dispatchEvent(new Event("change", { bubbles: true }));
  await tick();
  button("Send answer").click();
  await new Promise((resolve) => setTimeout(resolve, 1300));
  button("Back").click();
  await tick();
  button("Back").click();
  await tick();
  assert(
    document.querySelector<HTMLInputElement>('input[type="radio"]')!.checked &&
      document.querySelector("textarea")!.value.includes("Keep the action visible."),
    "failed mixed submission retains selection and explanation",
  );
  button("Check again").click();
  await tick();
  button("Continue").click();
  await tick();
  button("Continue").click();
  await tick();
  response.value = "success";
  response.dispatchEvent(new Event("change", { bubbles: true }));
  await tick();
  button("Send answer").click();
  await new Promise((resolve) => setTimeout(resolve, 1300));
  const payload = JSON.parse(
    document.querySelector('[aria-label="Synthetic answer payload"]')!.textContent!,
  );
  assert(
    payload.key === "fixture:worker:request" &&
      payload.schemaHash === "synthetic-schema" &&
      payload.answers.choice === " native value \n\nKeep the action visible.\nPreserve the draft.",
    "mixed answer uses the exact request identity and native custom string",
  );
  assert(
    document.querySelector('[aria-label="Main submissions"]')!.textContent === count &&
      document.querySelector('[data-testid="composer-editor"]')!.textContent === draft,
    "mixed answer lifecycle preserves the main draft and submission count",
  );
  return results;
}
