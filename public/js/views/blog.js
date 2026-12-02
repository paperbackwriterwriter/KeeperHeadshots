import { html } from "../core.js";
import { footer } from "./landing.js";

// /blog: the server sends the articles in the page itself (lib/blog.js,
// lib/seo.js) and this view keeps them (app.js carries the element over
// while the page is swapped in). Links to and from the blog load the page
// fresh (app.js).
let shown = false;

export function renderBlog({ root }) {
  // Back/Forward within the blog: load that address fresh, from the server.
  if (shown) return void location.reload();
  shown = true;
  // The server sent the articles in the page; keep them and add the footer.
  const ssr = root.querySelector("[data-blog-ssr]");
  if (ssr) {
    if (ssr.dataset.title) document.title = ssr.dataset.title;
    root.innerHTML = footer().v;
    root.prepend(ssr);
    return;
  }
  // (Only if the page arrived without its articles.)
  root.innerHTML = html`
  <main id="main" class="container app-main view-enter blog-page">
    <header class="blog-head">
      <p class="eyebrow"><span class="dot"></span>Blog</p>
      <h1 class="display h-1" style="margin-top:12px">Headshot tips and guides</h1>
      <p class="lede">Advice on professional headshots: what to wear, where to use them, and how to make a great first impression online.</p>
    </header>
    <p class="blog-fallback muted">The articles didn't load. Check your connection and <a class="link" href="/blog">try again</a>.</p>
  </main>
  ${footer()}`.v;
}
