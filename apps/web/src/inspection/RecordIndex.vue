<script setup lang="ts">
import { shallowRef, watchPostEffect } from 'vue';
const { prefix, sections } = defineProps<{ label: string; prefix: string; sections: ReadonlyArray<readonly [string, string]> }>();
const nav = shallowRef<HTMLElement | null>(null), active = shallowRef('');
watchPostEffect(cleanup => {
  const bar = nav.value, body = bar?.closest<HTMLElement>('.pane-body');
  if (!bar || !body) return;
  const targets = sections.map(([key]) => document.getElementById(prefix + '-' + key)).filter(el => el !== null);
  let frame = 0;
  function read() {
    frame = 0;
    const top = bar!.getBoundingClientRect().bottom + 2;
    const atEnd = body!.scrollHeight > body!.clientHeight && body!.scrollTop + body!.clientHeight >= body!.scrollHeight - 1;
    active.value = (atEnd ? targets.at(-1) : targets.findLast(el => el.getBoundingClientRect().top <= top) ?? targets[0])?.id ?? '';
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(read); };
  const observer = new ResizeObserver(schedule);
  observer.observe(body);
  if (bar.parentElement) observer.observe(bar.parentElement);
  body.addEventListener('scroll', schedule, { passive: true });
  read();
  cleanup(() => { observer.disconnect(); body.removeEventListener('scroll', schedule); cancelAnimationFrame(frame); });
});
function jump(event: MouseEvent, id: string) {
  const section = document.getElementById(id);
  if (!section || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const disclosure = section.closest('details');
  if (disclosure) disclosure.open = true;
  section.focus({ preventScroll: true });
  section.scrollIntoView({ block: 'start' });
}
</script>
<template>
  <nav v-if="sections.length > 1" ref="nav" class="record-index" :aria-label="$t(label)">
    <a v-for="[key, text] in sections" :key="key" :href="'#' + prefix + '-' + key"
      :aria-current="active === prefix + '-' + key ? 'location' : undefined"
      @click="jump($event, prefix + '-' + key)">{{ $t(text) }}</a>
  </nav>
</template>
