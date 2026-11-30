import type {ChangeDiff} from "./types.js";

type SaveStateLike = {saveStateContent?: unknown};

function parseContent(state: unknown): {changeGroups?: Array<{groupChanges?: Array<{changeValue?: unknown}>}>} | null {
  if (state == null || typeof state !== "object") return null;
  const content = (state as SaveStateLike).saveStateContent;
  if (typeof content !== "string") return null;
  try {
    return JSON.parse(content) as {changeGroups?: Array<{groupChanges?: Array<{changeValue?: unknown}>}>};
  } catch {
    return null;
  }
}

function friendlyProperty(ident: string): string {
  return (
    {
      SetTextColor: "textColor",
      SetBorderColor: "borderColor",
      SetBackgroundColor: "backgroundColor",
      SetFontSize: "fontSize",
      ShowHide: "visibility",
      PlayAlertSound: "sound",
      PlayAlertSoundPositional: "sound",
      CustomAlertSound: "sound",
      CommunitySound: "sound",
      MinimapIcon: "minimap",
      PlayEffect: "effect",
      DisableDropSound: "disableDropSound",
      UsedEntryStyleCombi: "styleCombo",
    } as Record<string, string>
  )[ident] ?? ident;
}

function changeMap(state: unknown): Map<string, {ruleId: string; identifier: string; value: unknown}> {
  const map = new Map<string, {ruleId: string; identifier: string; value: unknown}>();
  const content = parseContent(state);
  for (const group of content?.changeGroups ?? []) {
    for (const change of group.groupChanges ?? []) {
      const value = change.changeValue as
        | {
            identifier?: {identifier?: string} | string;
            newValue?: unknown;
            items?: Array<{utilStats?: {cName?: string; itemTag?: {value?: string}}}>;
          }
        | undefined;
      if (!value) continue;
      const identifier =
        typeof value.identifier === "string" ? value.identifier : (value.identifier?.identifier ?? "unknown");
      const item = value.items?.[0];
      const ruleId = item?.utilStats?.cName ?? item?.utilStats?.itemTag?.value ?? "global";
      map.set(`${ruleId}|${identifier}`, {ruleId, identifier, value: value.newValue});
    }
  }
  return map;
}

export function diffSaveStates(before: unknown, after: unknown): ChangeDiff[] {
  const beforeMap = changeMap(before);
  const afterMap = changeMap(after);
  const changes: ChangeDiff[] = [];
  for (const [key, value] of afterMap) {
    const previous = beforeMap.get(key);
    if (!previous || JSON.stringify(previous.value) !== JSON.stringify(value.value)) {
      changes.push({
        ruleId: value.ruleId,
        property: friendlyProperty(value.identifier),
        identifier: value.identifier,
        from: previous?.value ?? null,
        to: value.value,
      });
    }
  }
  for (const [key, value] of beforeMap) {
    if (!afterMap.has(key)) {
      changes.push({
        ruleId: value.ruleId,
        property: friendlyProperty(value.identifier),
        identifier: value.identifier,
        from: value.value,
        to: null,
      });
    }
  }
  return changes;
}

export function textDiffOfChanges(changes: ChangeDiff[]): string {
  if (changes.length === 0) return "no changes";
  return changes
    .map(
      (change) =>
        `${change.ruleId}.${change.property}: ${JSON.stringify(change.from)} -> ${JSON.stringify(change.to)}`,
    )
    .join("\n");
}
