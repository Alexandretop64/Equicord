import { execSync } from "node:child_process";

const sources = [
    { from: "Accentaro/gameSessionSpoofer/gameSessionSpoofer", to: "src/userplugins/gameSessionSpoofer" },
    { from: "LostMorality/cordmuffin/custom-creations/gameIdler", to: "src/userplugins/gameIdler" },
    { from: "LostMorality/cordmuffin/custom-creations/streamIdler", to: "src/userplugins/streamIdler" },
    { from: "LostMorality/cordmuffin/custom-creations/profileImages", to: "src/userplugins/profileImages" },
    { from: "LostMorality/cordmuffin/custom-creations/badgeTierViewer", to: "src/userplugins/badgeTierViewer" },
    { from: "LostMorality/cordmuffin/custom-creations/questRunner", to: "src/userplugins/questRunner" },
    { from: "LostMorality/cordmuffin/custom-creations/smokescreen", to: "src/userplugins/smokescreen" },
    { from: "aboveproof/BadgeFarmer", to: "src/userplugins/BadgeFarmer" },

];

for (const { from, to } of sources) {
    console.log(`Updating ${to} <- ${from}`);
    execSync(`degit ${from} ${to} --force`, { stdio: "inherit" });
}
