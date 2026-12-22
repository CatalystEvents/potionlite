const byId = (id) => document.getElementById(id);
const choices = [...document.querySelectorAll(".choices button")];
const shot = byId("shot"),
  link = byId("open"),
  dialog = document.querySelector("dialog");
let current = 0;
function select(index) {
  current = (index + choices.length) % choices.length;
  const choice = choices[current];
  choices.forEach((button) =>
    button.setAttribute("aria-pressed", String(button === choice)),
  );
  link.href = shot.src = "screens/" + choice.dataset.name + ".png";
  shot.alt = choice.dataset.alt;
  shot.classList.toggle("phone", choice.dataset.name === "mobile");
  link.scrollTop = 0;
  byId("mobile-copy").textContent = choice.querySelector("span").textContent;
  const list = choice.parentElement;
  if (list.scrollWidth > list.clientWidth) {
    list.scrollLeft +=
      choice.getBoundingClientRect().left -
      list.getBoundingClientRect().left -
      (list.clientWidth - choice.offsetWidth) / 2;
  }
  byId("caption").textContent = choice.firstChild.textContent;
  byId("count").textContent =
    String(current + 1).padStart(2, "0") +
    " / " +
    String(choices.length).padStart(2, "0");
}
choices.forEach((choice, index) => (choice.onclick = () => select(index)));
byId("prev").onclick = () => select(current - 1);
byId("next").onclick = () => select(current + 1);
byId("zoom").onclick = link.onclick = (event) => {
  if (!dialog.showModal) return;
  event.preventDefault();
  byId("full").src = shot.src;
  byId("full").alt = shot.alt;
  dialog.showModal();
  dialog.scrollTop = 0;
};
dialog.onclick = (event) => {
  if (event.target === dialog) dialog.close();
};
document.querySelectorAll("[data-copy]").forEach((button) => {
  const label = button.textContent;
  button.onclick = async () => {
    const node = byId(button.dataset.copy);
    try {
      await navigator.clipboard.writeText(node.textContent);
      button.textContent = "Copied!";
    } catch {
      window.getSelection().selectAllChildren(node);
      button.textContent = "Selected for copying";
    }
    setTimeout(() => (button.textContent = label), 2200);
  };
});

// Use the repository hosting this project site, including forks.
const owner = location.hostname.match(/^([a-z0-9-]+)\.github\.io$/i)?.[1];
const repo = location.pathname.split("/")[1];
if (owner && /^[a-z0-9_.-]+$/i.test(repo) && repo !== "index.html") {
  byId("source").href = "https://github.com/" + owner + "/" + repo;
}
