<script setup lang="ts">
// The supported games with the covers the launcher shows, from the app itself.
import { withBase } from 'vitepress'

const covers = import.meta.glob<string>('../../../apps/overlay/src/launcher/covers/*-portrait.webp', { eager: true, import: 'default' })
const cover = (id: string) => covers[`../../../apps/overlay/src/launcher/covers/${id}-portrait.webp`]

const GAMES = [
  { id: 'sons-of-the-forest', name: 'Sons of the Forest', about: "Caves and bunkers in 3D, routes, Kelvin's orders" },
  { id: 'grounded-2', name: 'Grounded 2', about: 'The park and the Abyss, landmark photos, PEEP.R' },
  { id: 'sunkenland', name: 'Sunkenland', about: 'What each island holds, your crew, shared marks' },
  { id: 'valheim', name: 'Valheim', about: 'A map of your own world, bosses, nearest biome' },
  { id: 'stranded-deep', name: 'Stranded Deep', about: 'Every island of your world, bosses and the carrier' },
  { id: 'enshrouded', name: 'Enshrouded', about: 'Embervale shaded by height, spires and vaults' },
  { id: 'subnautica-2', name: 'Subnautica 2', about: 'The seabed by depth, fragments and deposits' },
  { id: 'the-long-dark', name: 'The Long Dark', about: 'Every region and building, from its own maps' },
]
</script>

<template>
  <section class="games">
    <h2>Seven games, and more to come</h2>
    <ul>
      <li v-for="game in GAMES" :key="game.id">
        <a :href="withBase(`/supported-games/${game.id}`)">
          <img :src="cover(game.id)" :alt="`${game.name} cover`" width="300" height="450" loading="lazy" />
          <span class="name">{{ game.name }}</span>
          <span class="about">{{ game.about }}</span>
        </a>
      </li>
    </ul>
    <p class="credits">
      Cover art belongs to each game's developers and publishers, from their Steam store pages
      (<a href="https://github.com/HYPExMon5ter/game-maps/blob/master/apps/overlay/src/launcher/covers/CREDITS.md">credits</a>).
    </p>
  </section>
</template>

<style scoped>
.games {
  margin-top: 56px;
}
h2 {
  font-size: 24px;
  font-weight: 650;
  margin-bottom: 20px;
  color: var(--vp-c-text-1);
}
ul {
  list-style: none;
  padding: 0;
  margin: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(100px, 1fr));
  gap: 20px 14px;
}
@media (min-width: 960px) {
  ul {
    grid-template-columns: repeat(7, 1fr);
  }
}
/* Beats the theme's spacing between list items, which would push every cover but the first down. */
.games li {
  margin: 0;
}
a {
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: inherit;
  text-decoration: none;
}
img {
  width: 100%;
  height: auto;
  aspect-ratio: 2 / 3;
  object-fit: cover;
  border-radius: 12px;
  border: 1px solid var(--vp-c-divider);
  transition: transform 0.15s ease, box-shadow 0.15s ease;
}
a:hover img,
a:focus-visible img {
  transform: translateY(-3px);
  box-shadow: 0 14px 30px -16px rgb(15 22 20 / 0.6);
}
.name {
  margin-top: 6px;
  font-weight: 650;
  font-size: 15px;
}
.about {
  font-size: 13px;
  line-height: 1.4;
  color: var(--vp-c-text-2);
}
.credits {
  margin-top: 18px;
  font-size: 12px;
  color: var(--vp-c-text-3);
}
.credits a {
  display: inline;
  color: var(--vp-c-brand-1);
  text-decoration: underline;
}
</style>
