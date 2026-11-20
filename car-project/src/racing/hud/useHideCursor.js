// Hides the mouse pointer while the player is driving, like most racing games: gone during the start lights and
// on track, back the moment the mouse moves, gone again after IDLE_MS of stillness. Always visible in the menus,
// while paused, in the pit-stop question (the code editor needs it) and on the results screen.
// Works through a class on <html> (.race-cursor-hidden in hud.css), removed whenever the game unmounts.
import { useEffect } from "react";

const IDLE_MS = 1500;
const DRIVING = ["countdown", "racing"];

// gameState from the store; inputLocked = the site has its own overlay up (pit question).
export default function useHideCursor(gameState, inputLocked) {
  useEffect(() => {
    const root = document.documentElement;
    const driving = DRIVING.includes(gameState) && !inputLocked;
    if (!driving) {
      root.classList.remove("race-cursor-hidden");
      return undefined;
    }
    let timer = 0;
    const hideSoon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => root.classList.add("race-cursor-hidden"), IDLE_MS);
    };
    const onMove = () => {
      root.classList.remove("race-cursor-hidden");
      hideSoon();
    };
    root.classList.add("race-cursor-hidden");
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", onMove);
      root.classList.remove("race-cursor-hidden");
    };
  }, [gameState, inputLocked]);
}
