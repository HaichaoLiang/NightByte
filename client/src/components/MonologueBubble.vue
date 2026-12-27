<script setup>
import { computed } from 'vue'
import { subtitles } from '../utils/wolfRecording'

const props = defineProps({note:String})
const parts = computed(() => subtitles(props.note || ''))
</script>

<template>
  <div v-if="note" class="bubble"><b>独白　</b><span v-for="(part,i) in parts" :key="i"
    :class="{keyword:part.color}" :style="{color:part.color}">{{ part.word }}</span></div>
</template>

<style scoped>
.bubble {white-space:normal;width:100%;position:relative;z-index:1;padding:.9cqw 1.4cqw 1.3cqw;background:#fff6de;color:#111b25;font-size:var(--note-size,2.22cqw);line-height:1.31;text-align:left;font-weight:700;border:.45cqw solid #09101b;box-shadow:0 0 0 .25cqw var(--model);overflow-wrap:anywhere;}
.bubble b {display:inline;color:#604978;font-size:1.85cqw;letter-spacing:.08em;margin-bottom:.35cqw}
.bubble:after {content:'';position:absolute;bottom:-1.6cqw;left:45%;border:1.9cqw solid transparent;border-top:2.2cqw solid #fff6de;border-bottom:0}
.bubble .keyword {font-size:1.12em;line-height:1;font-weight:900;background:#0d1e27;padding:0 .1em}
</style>
