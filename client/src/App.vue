<template>
  <div class="app">
    <nav class="navbar" aria-label="主导航" @keydown.esc="menuOpen = false">
      <div class="nav-inner">
        <router-link to="/" class="nav-brand" @click="menuOpen = false">
          <b aria-hidden="true">&gt;_</b> 夜局 <span>NightByte</span>
        </router-link>
        <button class="burger-btn" aria-controls="navigation" :aria-expanded="menuOpen"
          :aria-label="menuOpen ? '关闭导航' : '展开导航'" @click="menuOpen = !menuOpen" :class="{ open: menuOpen }">
          <span></span><span></span><span></span>
        </button>
        <div id="navigation" class="nav-links" :class="{ open: menuOpen }" @click="menuOpen = false">
          <router-link to="/" active-class="active">首页</router-link>
          <router-link to="/games" :class="{ active: $route.name === 'game' }" active-class="active">对局</router-link>
          <router-link to="/stats" active-class="active">统计</router-link>
          <router-link v-if="!isStatic" to="/settings" active-class="active">设置</router-link>
        </div>
        <router-link v-if="!isStatic" to="/new" class="create-link" @click="menuOpen = false"><span aria-hidden="true">＋</span>新建对局</router-link>
        <div v-if="menuOpen" class="nav-overlay" @click="menuOpen = false"></div>
      </div>
    </nav>
    <main class="main-content">
      <router-view :key="$route.params.id" />
    </main>
  </div>
</template>

<script setup>
import { ref } from 'vue'
import { isStatic } from './composables/useApi'

const menuOpen = ref(false)
</script>
