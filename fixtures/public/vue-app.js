/* Vue 3 app using the global build and runtime-compiled templates (classic script). */
(function () {
  const { createApp, ref, computed } = Vue;
  createApp({
    setup() {
      const tab = ref("overview");
      const reviews = ref(null);
      const openTab = async (name) => {
        tab.value = name;
        if (name === "reviews" && reviews.value === null) {
          const r = await fetch("/api/reviews");
          reviews.value = (await r.json()).reviews;
        }
      };
      const rows = ref([
        { name: "Studio Headphones H2", price: 129, battery: 40 },
        { name: "Noise-Cancelling Earbuds", price: 99, battery: 8 },
        { name: "Bluetooth Speaker Mini", price: 35, battery: 12 },
        { name: "Portable DAC Amp", price: 58, battery: 10 },
      ]);
      const sortKey = ref("");
      const sortDir = ref(1);
      const sorted = computed(() => {
        if (!sortKey.value) return rows.value;
        return [...rows.value].sort((a, b) => (a[sortKey.value] > b[sortKey.value] ? 1 : -1) * sortDir.value);
      });
      const sortBy = (k) => {
        if (sortKey.value === k) sortDir.value = -sortDir.value;
        else { sortKey.value = k; sortDir.value = 1; }
      };
      const email = ref("");
      const agree = ref(false);
      const error = ref("");
      const done = ref("");
      const subscribe = () => {
        done.value = "";
        if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email.value)) { error.value = "Please enter a valid e-mail address."; return; }
        if (!agree.value) { error.value = "Please confirm that you agree to receive e-mails."; return; }
        error.value = "";
        done.value = "Thanks! We will write to " + email.value + ".";
      };
      return { tab, reviews, openTab, sorted, sortBy, sortKey, sortDir, email, agree, error, done, subscribe };
    },
    template: `
      <h1>Studio Headphones H2</h1>
      <div class="tabs" role="tablist">
        <button role="tab" :aria-selected="String(tab==='overview')" @click="openTab('overview')">Overview</button>
        <button role="tab" :aria-selected="String(tab==='reviews')" @click="openTab('reviews')">Reviews</button>
        <button role="tab" :aria-selected="String(tab==='specs')" @click="openTab('specs')">Specs</button>
      </div>
      <section v-show="tab==='overview'" id="overview"><p>Closed-back studio headphones with a detachable cable and replaceable pads. Price: <strong class="price">$129.00</strong></p></section>
      <section v-show="tab==='reviews'" id="reviews">
        <p v-if="reviews===null">Loading reviews…</p>
        <article v-else v-for="r in reviews" :key="r.author" class="review"><h3 class="author">{{ r.author }}</h3><p>{{ '★'.repeat(r.stars) }} — {{ r.text }}</p></article>
      </section>
      <section v-show="tab==='specs'" id="specs"><dl><dt>Driver</dt><dd>40 mm dynamic</dd><dt>Impedance</dt><dd>32 Ω</dd><dt>Weight</dt><dd>265 g</dd></dl></section>
      <h2>Compare</h2>
      <table id="compare"><thead><tr><th><button @click="sortBy('name')">Product</button></th><th><button @click="sortBy('price')">Price</button></th><th><button @click="sortBy('battery')">Battery (h)</button></th></tr></thead>
        <tbody><tr v-for="r in sorted" :key="r.name"><td>{{ r.name }}</td><td>{{ '$' + r.price }}</td><td>{{ r.battery }}</td></tr></tbody></table>
      <h2>Newsletter</h2>
      <form @submit.prevent="subscribe" novalidate>
        <label for="nl-email">E-mail</label> <input id="nl-email" v-model="email" type="email">
        <label><input type="checkbox" v-model="agree"> I agree to receive product e-mails</label>
        <button class="btn" type="submit">Subscribe</button>
      </form>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <p v-if="done" class="ok" role="status">{{ done }}</p>
    `,
  }).mount("#app");
})();
