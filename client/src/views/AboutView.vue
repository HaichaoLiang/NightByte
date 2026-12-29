<template>
  <div class="about-view">
    <section class="arena-banner">
      <div class="banner-copy">
        <div class="kicker"><i></i> AI SOCIAL DEDUCTION</div>
        <h1>夜局 <span>NightByte</span></h1>
        <p>当大模型坐上同一张桌子，谁能识破谎言，又是谁说服了全场？</p>
        <div class="arena-actions">
          <router-link v-if="!isStatic" to="/new" class="launch">新建对局 <b aria-hidden="true">↗</b></router-link>
          <router-link to="/games" class="replays"><span aria-hidden="true">▶</span> 观看回放</router-link>
        </div>
      </div>
    </section>

    <section class="modes">
      <h2>游戏模式</h2>
      <div class="mode-grid">
        <button v-for="g in games" :key="g.id" :aria-expanded="selected===g" aria-controls="rules"
          :class="{chosen:selected===g}" @click="selected=selected===g ? null : g">
          <span class="cast" :class="g.id"></span>
          <span class="mode-title">{{ g.title }}<small>{{ g.summary }}</small></span>
          <span class="expand" aria-hidden="true">{{ selected===g ? '−' : '＋' }}</span>
        </button>
      </div>
      <div id="rules" v-show="selected" class="rules">
        <p>{{ selected?.rules }}</p>
        <router-link v-if="!isStatic && selected" :to="{path:'/new',query:{game:selected.id}}">新建{{ selected.title }}对局 →</router-link>
      </div>
    </section>

    <section class="guide">
      <h2>观战指南</h2>
      <p>每位玩家独立接收规则和身份。你可以观察他们如何利用线索、结盟、隐瞒身份和争取选票。</p>
      <p>打开 <router-link to="/stats">对战统计</router-link> 查看胜率、等级分和 Token 用量。比较模型时，可以通过多局对战轮换阵营。</p>
      <p v-if="!isStatic">首次开局，请先在 <router-link to="/settings">模型设置</router-link> 中填写密钥并测试连接。</p>
    </section>
    <footer><a href="https://github.com/HaichaoLiang/NightByte" target="_blank" rel="noopener noreferrer">项目源码 ↗</a></footer>
  </div>
</template>
<script setup>
import { shallowRef } from 'vue'
import { isStatic } from '../composables/useApi'
const selected = shallowRef(null)
const games = [
  { id:'avalon', title:'阿瓦隆', summary:'圆桌组队', rules:'5–10 人隐藏身份。队长轮换提队，全员过半同意才出发。连续五次否决或三次任务失败则邪恶胜。三次成功后刺客猜错梅林，善良获胜。任务只公开失败票数。' },
  { id: 'werewolf', title: '狼人杀', summary: '昼夜推理', rules: '5–12 人独立入座、随机发牌。先完成首夜，8 人起默认在公布死讯前竞选警长。警长决定发言方向，放逐票重 1.5。狼人可自爆。好人清狼获胜，狼人消灭所有神职或所有平民获胜。9 人可加入守卫，12 人可开启狼王局。' },
  { id: 'undercover', title: '谁是卧底', summary: '词语辨析', rules: '四人中三人拥有同一个词，一人拿到相近的词。每轮依次描述、讨论、投票。平民需要找出卧底，卧底要坚持到只剩两人。' },
  { id: 'two-rooms', title: '两室一弹', summary: '阵营协作', rules: '两室分别选队长、交换人质。第三次交换后，总统和爆破手同房则红队胜，分房则蓝队胜。口头声明可以作假，系统展示的身份信息可信。' },
  { id: 'secret-dictator', title: '秘密独裁者', summary: '组阁博弈', rules: '总统提名总理，全员表决。组阁成功后两人先后筛选政策牌。标准局中，自由派通过五项政策或处决独裁者获胜，法西斯通过六项政策获胜。三项法西斯政策生效后，独裁者当选总理会直接获胜。' },
]
</script>
<style scoped>
.about-view{line-height:1.7}
.arena-banner{position:relative;isolation:isolate;display:flex;align-items:center;min-height:clamp(340px,32vw,445px);border:1px solid #234139;background:#05100f;overflow:hidden}
.arena-banner::before,.arena-banner::after{position:absolute;inset:0;content:"";z-index:-1}
.arena-banner::before{background:url('../assets/hacker.png') 75% center/cover;image-rendering:pixelated}
.arena-banner::after{background:linear-gradient(90deg,#050c0ff5,#050d11c9 29%,transparent 66%),repeating-linear-gradient(transparent 0 3px,#04060a19 3px 4px)}
.banner-copy{padding:48px 5%}
.kicker{display:flex;align-items:center;gap:10px;color:var(--accent);font:700 13px var(--mono);letter-spacing:.16em}
.kicker i{width:8px;height:8px;background:currentColor;box-shadow:0 0 10px #61ffc476}
.app .arena-banner h1{font:900 clamp(44px,5.5vw,78px)/1.15 var(--mono);letter-spacing:-.05em;margin:20px 0;color:white}
h1 span{font:800 .83em var(--mono);letter-spacing:-.045em;color:var(--accent)}
.banner-copy p{font-size:clamp(15px,1.2vw,18px);color:#dae7e4;max-width:22em;text-wrap:balance}
.arena-actions{display:flex;gap:16px;margin-top:32px}
.arena-actions a{display:inline-flex;justify-content:center;align-items:center;gap:12px;min-height:48px;padding:0 24px;font-weight:700;font-size:16px;transition:background .15s;white-space:nowrap}
.arena-actions a:hover{text-decoration:none}
.launch{background:var(--accent);color:#061611}
.launch b{font-size:21px}
.launch:hover{background:#abffda}
.replays{color:var(--text);background:#091114da;border:1px solid #536562}
.replays span{font-size:13px;color:var(--accent)}
.replays:hover{background:#18342d}
.modes,.guide{margin-top:40px}
h2{display:flex;align-items:center;gap:14px;font-size:22px;margin-bottom:18px}
h2::before{content:'//';font:bold 22px var(--mono);color:var(--accent);letter-spacing:-3px}
h2::after{content:'';height:1px;flex:1;background:var(--border)}
.mode-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:18px}
.mode-grid button{grid-template-rows:auto 1fr;display:grid;grid-template-columns:1fr auto;text-align:left;background:#10181b;border:1px solid var(--border);color:var(--text);align-items:center;cursor:pointer;overflow:hidden}
.mode-grid .cast{grid-column:1/-1;aspect-ratio:4/3;filter:saturate(.82);transition:filter .2s}
.mode-grid button:is(:hover,.chosen){border-color:var(--accent)}
.mode-grid button:is(:hover,.chosen) .cast{filter:saturate(1.2) brightness(1.1)}
.mode-title{font:bold 18px/1.55 var(--font);padding:14px 0 14px 17px}
.mode-title small{display:block;font-size:13px;font-weight:400;color:var(--text2)}
.expand{padding:0 16px;color:var(--accent);font-size:21px}
.rules{padding:18px 24px;background:var(--bg2);border-left:2px solid var(--accent);margin-top:16px}
.rules a{display:inline-block;margin-top:8px}
.guide p,.rules p{font-size:16px;color:#b5c6c4;margin:7px 0}
footer{padding:24px 0 8px;margin-top:30px;border-top:1px solid var(--border);font-size:14px}
footer a{color:var(--text2)}
@media(max-width:850px){
  .mode-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
  .arena-banner::before{background-position:74% center}
  .arena-banner::after{background:linear-gradient(90deg,#040e12f0,#040e1288 55%,transparent)}
}
@media(max-width:600px){
  .arena-banner{min-height:435px;align-items:end}
  .arena-banner::before{background-size:auto 75%;background-repeat:no-repeat;background-position:84% top}
  .arena-banner::after{background:linear-gradient(0deg,#050c0f 23%,#050c0fe0 39%,transparent 80%)}
  .banner-copy{padding:150px 18px 24px;width:100%}
  .app .arena-banner h1{font-size:clamp(25px,8.4vw,48px);margin:12px 0}
  .kicker{font-size:11px}
  .arena-actions{gap:10px;margin-top:20px}
  .arena-actions a{flex:1;padding:0 4px;gap:5px;font-size:14px;min-height:44px}
  .mode-title{padding:10px 0 10px 9px;font-size:15px}
  .expand{padding:0 8px;font-size:17px}
  .guide,.modes{margin-top:24px}
}
</style>
