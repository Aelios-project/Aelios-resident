// Pieces of markup the views share, as text: icons drawn in more than one place, and how a list of settings is laid
// out (app/settings-fields.js says what is in it). Loaded before the views.
var VIEW_ICONS = {
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>',
  chev: '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
  person: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="9" r="3.5"/><path d="M5.5 19.5c1.3-3.1 3.7-4.7 6.5-4.7s5.2 1.6 6.5 4.7"/></svg>'
};

/** The rows of `list` (an expression that gives settings): a name on the left, on the right what it is set to. */
function settingRows(list) {
  return String.raw`
    <template x-for="meta in ${list}" :key="meta.key">
      <div class="set">
        <div class="line">
          <span class="set-name">
            <button type="button" x-show="helpFor(meta)" @click="toggleHelp(meta.key)" :aria-expanded="String(Boolean(helpOpen[meta.key]))" x-text="meta.label"></button>
            <span x-show="!helpFor(meta)" x-text="meta.label"></span>
            <small x-show="subFor(meta)" x-text="subFor(meta)"></small>
            <small class="needs" x-show="missing(meta)">必填</small>
          </span>
          <template x-if="controlOf(meta) === 'switch'">
            <button class="switch" type="button" role="switch" :aria-checked="String(inEffect(meta) === 'on')" :aria-label="meta.label" :disabled="Boolean(configBusy)" @click="flip(meta)"></button>
          </template>
          <template x-if="controlOf(meta) === 'choice'">
            <span class="pick"><select :value="chosen(meta)" @change="pickOption(meta, $event.target.value)" :disabled="Boolean(configBusy)" :aria-label="meta.label">
              <template x-for="one in optionsOf(meta)" :key="one"><option :value="one" :selected="one === chosen(meta)" x-text="meta.labels ? choiceLabel(meta, one) : pickLabel(meta, one)"></option></template>
            </select></span>
          </template>
          <template x-if="controlOf(meta) === 'hours'">
            <button class="switch" type="button" role="switch" :aria-checked="String(hoursOn(meta))" :aria-label="meta.label" :disabled="Boolean(configBusy)" @click="flipHours(meta)"></button>
          </template>
          <template x-if="controlOf(meta) === 'steps'">
            <span class="step-now"><button class="icon-btn sm" type="button" x-show="stepSet(meta)" @click="stepReset(meta)" title="恢复默认" aria-label="恢复默认"><i class="i i-undo" aria-hidden="true"></i></button><b :class="stepSet(meta) && 'on'" x-text="stepLabel(meta)"></b></span>
          </template>
          <template x-if="controlOf(meta) === 'text'">
            <span class="type">
              <input x-model="configDraft[meta.key]" :type="field(meta.key).kind === 'secret' ? 'password' : 'text'" :placeholder="placeholderFor(meta)" :list="picksFor(meta).length ? 'picks-' + meta.key : null" autocomplete="off" autocapitalize="off" spellcheck="false" :aria-label="meta.label" @keydown.enter.prevent="configDirty(meta.key) && saveConfig(meta.key, configDraft[meta.key])">
              <template x-if="picksFor(meta).length"><datalist :id="'picks-' + meta.key"><template x-for="one in picksFor(meta)" :key="one"><option :value="one"></option></template></datalist></template>
              <button class="icon-btn sm primary" type="button" x-show="configDirty(meta.key)" :disabled="Boolean(configBusy)" @click="saveConfig(meta.key, configDraft[meta.key])" title="保存" aria-label="保存"><i class="i i-check" aria-hidden="true"></i></button>
              <button class="icon-btn sm" type="button" x-show="!configDirty(meta.key) && field(meta.key).kind === 'secret' && savedHere(meta.key)" :disabled="Boolean(configBusy)" @click="saveConfig(meta.key, '')" title="清除" aria-label="清除"><i class="i i-clear" aria-hidden="true"></i></button>
            </span>
          </template>
        </div>
        <template x-if="controlOf(meta) === 'steps'">
          <div class="slide" :class="stepSet(meta) && 'on'" :style="'--at:' + stepAt(meta) / Math.max(1, stepsOf(meta).length - 1)">
            <template x-for="(one, i) in stepsOf(meta)" :key="one"><i aria-hidden="true" :class="stepSet(meta) && i < stepAt(meta) && 'on'" :style="'--dot:' + i / Math.max(1, stepsOf(meta).length - 1)"></i></template>
            <input type="range" min="0" step="1" :max="stepsOf(meta).length - 1" :value="stepAt(meta)" :aria-label="meta.label" :aria-valuetext="stepLabel(meta)" @input="stepTo(meta, $event.target.value)" @pointerup="stepTo(meta, $event.target.value)" @keydown.enter.prevent="stepTo(meta, $event.target.value)">
          </div>
        </template>
        <template x-if="controlOf(meta) === 'hours' && hoursOn(meta)">
          <div class="line hours">
            <template x-for="end in ['start', 'end']" :key="end">
              <label class="pick"><span x-text="end === 'start' ? '从' : '到'"></span><select :value="hoursPart(meta, end)" @change="setHours(meta, end, $event.target.value)" :disabled="Boolean(configBusy)" :aria-label="end === 'start' ? '从几点' : '到几点'">
                <template x-for="h in 24" :key="h"><option :value="h - 1" :selected="h - 1 === hoursPart(meta, end)" x-text="(h - 1) + ' 点'"></option></template>
              </select></label>
            </template>
          </div>
        </template>
        <p class="help" x-show="helpOpen[meta.key]" x-text="helpFor(meta)"></p>
        <p class="hint needs" x-show="idleNote(meta)" x-text="idleNote(meta)"></p>
        <p class="error" x-show="configError[meta.key]" x-text="configError[meta.key]"></p>
      </div>
    </template>`;
}
