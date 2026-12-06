// Mount before Alpine initializes, like the other Resident views.
(function () {
  var marker = document.currentScript.previousElementSibling;
  var range = document.createRange();
  range.selectNode(marker);
  marker.replaceWith(range.createContextualFragment(String.raw`
  <template x-if="calling && !callUi.minimized">
    <section class="call-stage" role="dialog" aria-modal="true" aria-label="住户通话"
      x-init="$nextTick(() => $refs.callMinimize.focus())" @keydown.tab="keepCallFocus($event)" @keydown.escape.stop="toggleCallMinimize()">
      <header class="call-top">
        <button class="call-control" x-ref="callMinimize" type="button" @click="toggleCallMinimize()" aria-label="收起通话">收起</button>
        <div class="call-top-info">
          <span class="call-time" x-text="callClock()" aria-label="通话时长"></span>
          <span x-show="callUi.realtimeOn" class="call-realtime">实时转写</span>
        </div>
        <button class="call-control" type="button" @click="toggleCallCaptions()" :aria-pressed="callUi.showCaptions">字幕</button>
      </header>

      <div class="call-center">
        <div class="call-orb-wrap">
          <button class="call-orb" type="button" :class="'phase-' + (callUi.muted ? 'muted' : calling.phase)"
            :style="'--call-level:' + (calling.phase === 'speaking' ? callUi.speakerLevel : callUi.micLevel)"
            @click="interruptCall(false)" :disabled="calling.phase !== 'speaking'"
            :aria-label="calling.phase === 'speaking' ? '暂停住户说话，轮到我' : identity.name">
            <span class="call-ring" aria-hidden="true"></span><span class="call-ring" aria-hidden="true"></span><span class="call-ring" aria-hidden="true"></span>
            <span class="call-portrait" aria-hidden="true">
              <template x-if="identity.avatar"><img :src="identity.avatar" alt=""></template>
              <template x-if="!identity.avatar"><span x-text="initialOf(identity.name)"></span></template>
            </span>
          </button>
        </div>
        <div class="call-person">
          <h2 x-text="identity.name"></h2>
          <p class="call-phase" role="status" x-text="callLabel()"></p>
          <p class="call-hint" x-show="callUi.statusHint || calling.phase === 'speaking'" x-text="callUi.statusHint || '轻点头像插话'"></p>
          <button class="call-control call-recovery" type="button" x-show="callUi.audioBlocked" @click="resumeCallAudio()">恢复声音</button>
          <button class="call-control call-recovery" type="button" x-show="callUi.slowThinkingHint" :disabled="callUi.settingsBusy" @click="applyFastCallThinking()">缩短通话思考时间</button>
        </div>
      </div>

      <section class="call-captions" x-show="callUi.showCaptions && (callUi.userCaption || callUi.aiCaption)" aria-label="实时字幕">
        <p x-show="callUi.userCaption"><span>你</span><span x-text="callUi.userCaption"></span></p>
        <p class="call-caption-resident" x-show="callUi.aiCaption"><span x-text="identity.name"></span><span x-text="callUi.aiCaption"></span></p>
      </section>

      <footer class="call-dock">
        <div class="call-modes">
          <div class="call-mode-switch" role="group" aria-label="麦克风模式">
            <button class="call-control" type="button" @click="setCallMode('handsfree')" :aria-pressed="callUi.mode === 'handsfree'">自由对话</button>
            <button class="call-control" type="button" @click="setCallMode('ptt')" :aria-pressed="callUi.mode === 'ptt'">按住说话</button>
          </div>
          <button class="call-control call-barge" type="button" x-show="callUi.mode === 'handsfree'" @click="toggleCallBargeIn()"
            :aria-pressed="callUi.bargeIn" :disabled="callUi.settingsBusy">允许插话</button>
        </div>
        <button class="call-ptt" type="button" x-show="callUi.mode === 'ptt'" :disabled="callUi.muted" :aria-pressed="callUi.pttHeld"
          @pointerdown.prevent="if ($event.button === 0) { $el.setPointerCapture?.($event.pointerId); pttStart(); }"
          @pointerup.prevent="pttEnd()" @pointercancel="pttEnd(false)" @lostpointercapture="if (callUi.pttHeld) pttEnd(false)"
          @keydown.space.prevent="if (!$event.repeat) pttStart()" @keyup.space.prevent="pttEnd()"
          @keydown.enter.prevent="if (!$event.repeat) pttStart()" @keyup.enter.prevent="pttEnd()"
          @blur="if (callUi.pttHeld) pttEnd(false)" x-text="callUi.pttHeld ? '松开发送' : '按住说话'"></button>
        <div class="call-actions">
          <button class="call-control" type="button" @click="toggleCallMute()" :aria-pressed="callUi.muted" x-text="callUi.muted ? '取消静音' : '静音'"></button>
          <button class="call-hang" type="button" @click="endCall()">挂断</button>
          <button class="call-control" type="button" @click="toggleCallMinimize()">看聊天</button>
        </div>
      </footer>
    </section>
  </template>

  <aside class="call-pill" x-show="calling && callUi.minimized" aria-label="进行中的通话">
    <span class="call-pill-dot" aria-hidden="true"></span>
    <button class="call-pill-main" x-ref="callExpand" type="button" @click="toggleCallMinimize()" aria-label="展开通话">
      <strong x-text="identity.name"></strong><span class="call-pill-phase" x-text="callLabel()"></span><span class="call-time" x-text="callClock()"></span>
    </button>
    <button class="call-control" type="button" @click="toggleCallMute()" :aria-pressed="callUi.muted" x-text="callUi.muted ? '取消静音' : '静音'"></button>
    <button class="call-control call-pill-hang" type="button" @click="endCall()">挂断</button>
  </aside>
`));
})();
