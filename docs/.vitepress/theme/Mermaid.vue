<script lang="ts">
// Mermaid needs an id for each diagram that is unique on the page.
let count = 0;
</script>

<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { useData } from 'vitepress';

const props = defineProps<{ code: string }>();
const { isDark } = useData();
const source = decodeURIComponent(props.code);
const id = `mermaid-${count++}`;
const svg = ref('');
const failed = ref(false);

async function draw() {
  try {
    // Loaded only on pages that have a diagram.
    const { default: mermaid } = await import('mermaid');
    mermaid.initialize({ startOnLoad: false, theme: isDark.value ? 'dark' : 'neutral' });
    svg.value = (await mermaid.render(id, source)).svg;
    failed.value = false;
  } catch (err) {
    failed.value = true;
    console.error(err);
  }
}

onMounted(draw);
watch(isDark, draw);
</script>

<template>
  <pre v-if="failed">{{ source }}</pre>
  <div v-else class="mermaid-diagram" v-html="svg" />
</template>

<style scoped>
.mermaid-diagram {
  margin: 24px 0;
  overflow-x: auto;
  text-align: center;
}
</style>
