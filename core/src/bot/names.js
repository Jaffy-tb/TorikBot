// Random Minecraft names, mostly English words with a few first names mixed in, for "Generate new cracked account".
// Rules: 8-16 characters, only letters, digits and _, at least one capital and one digit.
// Shapes (weighted, about 4 in 5 are words only): StormyHunter93, CalmPanda13, Iron_Badger7,
// StoneWolf42, TheGrumpyOwl5, with names: LuckyJack3, LiamOtter8, EmmaFox77.
const FIRST = ("James John Robert Michael William David Richard Joseph Thomas Charles Daniel Matthew Anthony Mark Steven Paul Andrew Joshua Kevin Brian George Edward Ryan Jacob Gary Nicholas Eric Jonathan Justin Scott Brandon Benjamin Samuel Gregory Frank Patrick Jack Dennis Tyler Aaron Adam Nathan Henry Peter Zachary Kyle Noah Ethan Jeremy Walter Christian Keith Roger Austin Sean Gerald Carl Dylan Harold Jordan Jesse Bryan Lawrence Arthur Gabriel Bruce Logan Billy Joe Alan Juan Elijah Willie Albert Wayne Randy Mason Vincent Liam Philip Bobby Russell Louis Harry Bradley Oliver Leo Max Finn Owen Lucas Caleb Luke Isaac Connor Evan Cole Blake Jake Toby Alfie Charlie Archie Freddie Theo Reece Callum Lewis " +
  "Mary Patricia Jennifer Linda Elizabeth Susan Jessica Sarah Karen Lisa Nancy Betty Sandra Ashley Emily Donna Michelle Carol Amanda Melissa Deborah Stephanie Rebecca Sharon Laura Cynthia Amy Kathleen Angela Anna Brenda Emma Olivia Ruth Katie Rachel Megan Hannah Lauren Grace Chloe Sophie Lucy Ella Ruby Mia Holly Isla Amber Jade Poppy Daisy Molly Abby Zoe Lily Ava Erin Paige Megan Kayla Jenna Tessa Nina Rosie Evie Freya").split(" ");
const LAST = ("Smith Johnson Williams Brown Jones Miller Davis Wilson Moore Taylor Anderson Thomas Jackson White Harris Martin Thompson Clark Lewis Walker Hall Allen Young King Wright Scott Green Baker Adams Nelson Hill Campbell Mitchell Roberts Carter Phillips Evans Turner Parker Collins Edwards Stewart Morris Murphy Cook Rogers Morgan Cooper Peterson Bailey Reed Kelly Howard Cox Ward Richardson Watson Brooks Wood James Bennett Gray Hughes Price Sanders Myers Long Ross Foster Powell Jenkins Perry Russell Sullivan Bell Coleman Butler Barnes Fisher Henderson Graham Wallace West Cole Hayes Gibson Ellis Stone Hunt Black Fox Knight Mills Shaw Webb Lane Holmes Dunn Hart Payne Rhodes Fletcher Porter Hudson Marsh Blake Spencer Walsh Chapman Mason Day Burke Lloyd Palmer").split(" ");
const ADJ = ("Silent Lucky Happy Swift Brave Quiet Wild Dark Golden Silver Crimson Frosty Rusty Sleepy Sneaky Mighty Clever Lonely Crazy Jolly Noble Rapid Shady Stormy Sunny Misty Grumpy Fuzzy Tiny Big Little Old Iron Stone Shadow Bright Royal Lazy Salty Spicy Cosmic Rogue Hidden Bold Calm Cold Lost " +
  "Angry Bouncy Burnt Chunky Cranky Cursed Dusty Electric Fancy Fiery Gentle Giant Gloomy Greedy Hairy Hungry Icy Jumpy Lucid Lunar Mellow Moody Muddy Nimble Odd Proud Quick Rowdy Sacred Savage Scrappy Shiny Sly Smoky Soggy Solar Spooky Steady Sticky Stubborn Toxic Wicked Windy Witty Wobbly Zesty Ancient Blazing Hollow Primal Feral Frozen Mossy Rugged Sharp").split(" ");
const NOUN = ("River Badger Falcon Wolf Fox Bear Hawk Raven Tiger Otter Panda Eagle Viper Moose Bison Cobra Lynx Owl Crow Shark Storm Thunder Ember Frost Maple Oak Willow Pine Stone Brook Hill Ridge Field Meadow Harbor Canyon Comet Rocket Pickle Muffin Waffle Biscuit Noodle Pebble Turnip Button Tractor Lantern Anchor Arrow Hammer Knight Ranger Hunter Miner Farmer Baker Pilot Sailor Rider Archer " +
  "Beacon Blade Boulder Cactus Cinder Cliff Cloud Creeper Dagger Diamond Drifter Falcon Ferret Flint Gecko Ghost Goblin Gravel Griffin Hornet Husk Jackal Kraken Lava Lizard Mammoth Mango Marsh Moth Nomad Nugget Obsidian Pirate Potato Pumpkin Quartz Rabbit Reaper Rhino Salmon Scout Shovel Skull Sparrow Spider Squid Stag Thorn Toad Torch Walrus Wanderer Warden Weasel Whale Wizard Yeti Zombie Bandit Golem Hermit Phantom Raider Smith Spark Viking Wolfie Badger Cobble Ember").split(" ");

const ok = n => n.length >= 8 && n.length <= 16 && /^[A-Za-z0-9_]+$/.test(n) && /[A-Z]/.test(n) && /\d/.test(n);
function randomUsername(random = Math.random) {
  const pick = list => list[Math.floor(random() * list.length)];
  const num = () => { const r = random(); return r < 0.45 ? String(1 + Math.floor(random() * 99)) : r < 0.7 ? String(Math.floor(random() * 10)) : r < 0.9 ? String(1975 + Math.floor(random() * 37)) : String(100 + Math.floor(random() * 900)); };
  // [weight, shape]. Words only: about 80%. With an English first name: about 20%.
  const shapes = [
    [30, () => pick(ADJ) + pick(NOUN) + num()],            // StormyHunter93
    [14, () => pick(NOUN) + pick(NOUN) + num()],           // StoneWolf42
    [12, () => pick(ADJ) + "_" + pick(NOUN) + num()],      // Iron_Badger7
    [10, () => pick(ADJ) + pick(ADJ) + pick(NOUN) + num()], // GrumpyIcyOwl5
    [8,  () => "The" + pick(ADJ) + pick(NOUN) + num()],    // TheGrumpyOwl5
    [6,  () => pick(NOUN) + num() + pick(NOUN)],           // Wolf42Ranger
    [8,  () => pick(ADJ) + pick(FIRST) + num()],           // LuckyJack3
    [7,  () => pick(FIRST) + pick(NOUN) + num()],          // LiamOtter8
    [5,  () => pick(FIRST) + pick(LAST) + num()],          // EmmaFox77
  ];
  const total = shapes.reduce((t, [w]) => t + w, 0);
  const shape = () => { let r = random() * total; for (const [w, f] of shapes) { if ((r -= w) < 0) return f(); } return shapes[0][1](); };
  for (let i = 0; i < 500; i++) {
    let n = shape();
    if (n.length < 8) n += String(Math.floor(random() * 10)).repeat(8 - n.length);
    if (ok(n)) return n;
  }
  return "Player" + (1000 + Math.floor(random() * 9000));
}
module.exports = { randomUsername, isValidGenerated: ok };
