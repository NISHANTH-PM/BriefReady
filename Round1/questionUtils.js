export function assignUniqueItemIds(items) {
  const usedIds = new Set();
  const preserved = items.map((item) => {
    const id = item.id;
    const canPreserve = Number.isSafeInteger(id) && id >= 0 && !usedIds.has(id);
    if (canPreserve) usedIds.add(id);
    return canPreserve ? { ...item, id } : null;
  });

  let nextId = Math.max(-1, ...usedIds) + 1;
  return items.map((item, index) => {
    if (preserved[index]) return preserved[index];
    while (usedIds.has(nextId)) nextId += 1;
    const id = nextId;
    usedIds.add(id);
    nextId += 1;
    return { ...item, id };
  });
}

export function getSelectedQuestions(questions, questionChecks) {
  return questions.filter((question) => questionChecks[question.id] !== false);
}

export function buildQuestionMessage(questions, questionChecks, tone) {
  const checked = getSelectedQuestions(questions, questionChecks);
  const list = checked.map((question, index) => `${index + 1}. ${question.text}`).join("\n");
  if (tone === "Email") {
    return `Subject: A few questions before we start\n\nHi,\n\nThanks for the details. To build the right thing, could you confirm:\n\n${list}\n\nThanks,\n[Your name]`;
  }
  if (tone === "SMS") {
    return `Hi! A few quick questions before we start:\n${list}\n\nThanks!`;
  }
  return `Hi, a few quick questions:\n${list}\n\nThanks!`;
}
