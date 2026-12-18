// A plain deck: arrows, space or a click go through it, #3 opens the third.
const slides = [...document.querySelectorAll(".slide")];
slides.forEach((slide, i) => {
  const count = document.createElement("div");
  count.className = "count";
  count.textContent = `${i + 1} / ${slides.length}`;
  slide.appendChild(count);
});

let current = 0;
function show(next) {
  slides[current].classList.remove("active");
  current = Math.max(0, Math.min(next, slides.length - 1));
  slides[current].classList.add("active");
  slides.forEach((slide, i) => slide.classList.toggle("near", Math.abs(i - current) === 1));
  history.replaceState(null, "", `#${current + 1}`);
}
function fit() {
  const scale = Math.min(innerWidth / 1920, innerHeight / 1080);
  document.getElementById("stage").style.transform = `translate(-50%, -50%) scale(${scale})`;
}
const fromHash = () => (parseInt(location.hash.slice(1), 10) || 1) - 1;

addEventListener("resize", fit);
addEventListener("hashchange", () => show(fromHash()));
addEventListener("keydown", (e) => {
  if (["ArrowRight", "PageDown", " "].includes(e.key)) show(current + 1);
  if (["ArrowLeft", "PageUp"].includes(e.key)) show(current - 1);
});
document.getElementById("stage").addEventListener("click", (e) => {
  show(current + (e.clientX > innerWidth / 2 ? 1 : -1));
});
fit();
show(fromHash());
