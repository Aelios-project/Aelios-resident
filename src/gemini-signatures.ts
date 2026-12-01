type Fields = Record<string, unknown>;

export const SKIP_THOUGHT_SIGNATURE = "skip_thought_signature_validator";

export function isGeminiModel(name: string): boolean {
  return /(?:^|\/)gemini(?:-|$)/i.test(name);
}

export function isThoughtSignatureError(detail: string): boolean {
  return /INVALID_THOUGHT_SIGNATURE|thought[_ ]signature|thoughtSignature/i.test(detail);
}

const rejectedByModel = new Map<string, Set<string>>();
export function forgetRejectedGeminiSignatures(): void { rejectedByModel.clear(); }

function fields(value: unknown): Fields | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : undefined;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function signatures(value: unknown): string[] {
  const node = fields(value);
  const google = fields(fields(node?.extra_content)?.google);
  return [node?.thought_signature, google?.thought_signature]
    .filter((signature): signature is string => typeof signature === "string" && signature.length > 0);
}

function messageSignatures(message: Fields): string[] {
  return [message, ...list(message.content), ...list(message.tool_calls)].flatMap(signatures);
}

function withSignature(node: Fields, placeholder: boolean): Fields {
  const extra = fields(node.extra_content);
  const google = fields(extra?.google);
  const nestedSignature = google && Object.hasOwn(google, "thought_signature");
  if (!Object.hasOwn(node, "thought_signature") &&
    (placeholder ? google?.thought_signature === SKIP_THOUGHT_SIGNATURE : !nestedSignature)) return node;

  const next = { ...node };
  delete next.thought_signature;
  if (placeholder) {
    next.extra_content = { ...extra, google: { ...google, thought_signature: SKIP_THOUGHT_SIGNATURE } };
  } else if (nestedSignature) {
    const cleanGoogle = { ...google };
    delete cleanGoogle.thought_signature;
    const cleanExtra = { ...extra };
    if (Object.keys(cleanGoogle).length) cleanExtra.google = cleanGoogle;
    else delete cleanExtra.google;
    if (Object.keys(cleanExtra).length) next.extra_content = cleanExtra;
    else delete next.extra_content;
  }
  return next;
}

function stripSignatures(parts: unknown, signFirst = false): unknown {
  if (!Array.isArray(parts)) return parts;
  const next = parts.map((part, index) => {
    const node = fields(part);
    return node ? withSignature(node, signFirst && index === 0) : part;
  });
  return next.some((part, index) => part !== parts[index]) ? next : parts;
}

const REASONING_FIELDS = ["reasoning_content", "reasoning", "reasoning_details"];

function stripMessage(message: Fields): Fields {
  const assistant = message.role === "assistant";
  const clean = withSignature(message, false);
  const content = stripSignatures(message.content);
  const calls = stripSignatures(message.tool_calls, assistant);
  const reasoning = assistant && REASONING_FIELDS.some(key => Object.hasOwn(message, key));
  if (clean === message && content === message.content && calls === message.tool_calls && !reasoning) return message;

  const next = { ...clean };
  if (content !== message.content) next.content = content;
  if (calls !== message.tool_calls) next.tool_calls = calls;
  if (reasoning) for (const key of REASONING_FIELDS) delete next[key];
  return next;
}

function rewriteMessages(body: Fields, rewrite: (message: Fields) => Fields): Fields {
  const { messages } = body;
  if (!Array.isArray(messages)) return body;
  const next = messages.map(message => {
    const node = fields(message);
    return node ? rewrite(node) : message;
  });
  return next.some((message, index) => message !== messages[index]) ? { ...body, messages: next } : body;
}

/** Gemini needs a signature on the first call of a parallel batch, including batches from other models. */
export function prepareGeminiSignatures(model: string, body: Fields): Fields {
  const rejected = rejectedByModel.get(model);
  return rewriteMessages(body, message => {
    if (rejected?.size && messageSignatures(message).some(signature => rejected.has(signature))) {
      return stripMessage(message);
    }
    const calls = list(message.tool_calls);
    const first = fields(calls[0]);
    if (message.role !== "assistant" || !first || calls.some(call => signatures(call).length)) return message;
    return { ...message, tool_calls: [withSignature(first, true), ...calls.slice(1)] };
  });
}

function remember(model: string, signatures: Set<string>): void {
  if (!signatures.size) return;
  const known = rejectedByModel.get(model) ?? new Set<string>();
  for (const signature of signatures) {
    if (known.has(signature)) continue;
    if (known.size >= 256) known.delete(known.values().next().value!);
    known.add(signature);
  }
  if (!rejectedByModel.has(model) && rejectedByModel.size >= 64) {
    rejectedByModel.delete(rejectedByModel.keys().next().value!);
  }
  rejectedByModel.set(model, known);
}

/** The provider may only report the first bad signature. Clear all of them for a single retry. */
export function stripGeminiSignaturesOnError(model: string, body: Fields): { body: Fields; changed: boolean } {
  const rejected = new Set<string>();
  const next = rewriteMessages(body, message => {
    for (const signature of messageSignatures(message)) {
      if (signature !== SKIP_THOUGHT_SIGNATURE) rejected.add(signature);
    }
    return stripMessage(message);
  });
  remember(model, rejected);
  return { body: next, changed: next !== body };
}
