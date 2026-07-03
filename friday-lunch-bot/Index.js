require("dotenv").config();
const { App } = require("@slack/bolt");
const cron = require("node-cron");

const app = new App({
  token: process.env.SLACK_BOT_TOKEN,
  signingSecret: process.env.SLACK_SIGNING_SECRET,
  socketMode: true,
  appToken: process.env.SLACK_APP_TOKEN,
});

let state = resetState();

function resetState() {
  return {
    votes: {
      times: {},
    },
    suggestions: [], // [{ name, notes, suggestedBy, votes: Set(userIds) }]
    voters: new Set(),
    pollMessageTs: null,
    pollOpen: false,
  };
}

const TIME_OPTIONS = ["11:30 AM", "12:00 PM", "12:30 PM", "1:00 PM"];

function buildPollBlocks() {
  const timeVoteCounts = TIME_OPTIONS.map((t) => ({
    time: t,
    count: (state.votes.times[t] || new Set()).size,
  }));
  const maxTimeVotes = Math.max(...timeVoteCounts.map((t) => t.count), 0);
  const sortedTimes = [...timeVoteCounts].sort((a, b) => b.count - a.count);

  const blocks = [
    {
      type: "header",
      text: {
        type: "plain_text",
        text: "🍽️ FRIDAY LUNCH VOTE IS OPEN! 🗳️",
        emoji: true,
      },
    },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: "📣 *ATTENTION EVERYONE — GET READY FOR FRIDAY LUNCH!*\n\nVote for your preferred time and suggest a restaurant. The *majority wins!* Results close Thursday at midnight.\n\n_Spots must be within 1 mile of campus and seat 10+ people._",
      },
    },
    { type: "divider" },
    {
      type: "section",
      text: { type: "mrkdwn", text: "*🕐 Vote for a Time:*" },
    },
  ];

  for (const { time, count } of sortedTimes) {
    const voterList = state.votes.times[time]
      ? [...state.votes.times[time]].map((id) => `<@${id}>`).join(", ")
      : "";
    const voteBar = count > 0 ? "▓".repeat(count) + ` ×${count}` : "No votes yet";
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*${time}*  ${voteBar}${voterList ? `\n_Voted: ${voterList}_` : ""}`,
      },
      accessory: {
        type: "button",
        text: { type: "plain_text", text: `Vote ${time}`, emoji: true },
        value: time,
        action_id: `vote_time_${time.replace(/[^a-zA-Z0-9]/g, "_")}`,
        style: count === maxTimeVotes && count > 0 ? "primary" : undefined,
      },
    });
  }

  blocks.push({ type: "divider" });
  blocks.push({
    type: "section",
    text: {
      type: "mrkdwn",
      text: "*🍴 Restaurant Suggestions:*\n_All picks come from you! Suggest a spot below and vote for your favorite._",
    },
  });

  if (state.suggestions.length === 0) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: "_No restaurants suggested yet — be the first!_",
      },
    });
  } else {
    const maxRestaurantVotes = Math.max(...state.suggestions.map((s) => s.votes.size), 0);
    const sortedSuggestions = [...state.suggestions].sort((a, b) => b.votes.size - a.votes.size);

    for (const s of sortedSuggestions) {
      const voterList = [...s.votes].map((id) => `<@${id}>`).join(", ");
      const voteBar = s.votes.size > 0 ? "▓".repeat(s.votes.size) + ` ×${s.votes.size}` : "No votes yet";
      const isLeading = s.votes.size === maxRestaurantVotes && s.votes.size > 0;
      blocks.push({
        type: "section",
        text: {
          type: "mrkdwn",
          text: `${isLeading ? "🏆" : "✨"} *${s.name}*${s.notes ? ` — _${s.notes}_` : ""}\n_Suggested by <@${s.suggestedBy}>_\n${voteBar}${voterList ? `\n_Voted: ${voterList}_` : ""}`,
        },
        accessory: {
          type: "button",
          text: { type: "plain_text", text: "Vote 🗳️", emoji: true },
          value: s.name,
          action_id: `vote_suggestion_${s.name.replace(/[^a-zA-Z0-9]/g, "_")}`,
          style: isLeading ? "primary" : undefined,
        },
      });
    }
  }

  blocks.push({
    type: "actions",
    elements: [
      {
        type: "button",
        text: { type: "plain_text", text: "➕ Suggest a Restaurant", emoji: true },
        action_id: "open_suggest_modal",
        style: "primary",
      },
    ],
  });

  blocks.push({ type: "divider" });
  blocks.push({
    type: "context",
    elements: [
      {
        type: "mrkdwn",
        text: `🗳️ *${state.voters.size}* member(s) have voted so far · Poll closes Thursday at midnight · Results announced Friday morning`,
      },
    ],
  });

  return blocks;
}

async function sendFridayLunchPoll() {
  state = resetState();
  state.pollOpen = true;
  try {
    const result = await app.client.chat.postMessage({
      channel: process.env.CHANNEL_ID,
      text: "🍽️ Friday Lunch Vote is open!",
      blocks: buildPollBlocks(),
    });
    state.pollMessageTs = result.ts;
    console.log("Poll posted!", result.ts);
  } catch (err) {
    console.error("Failed to post poll:", err);
  }
}

async function updatePoll(client) {
  if (!state.pollMessageTs) return;
  await client.chat.update({
    channel: process.env.CHANNEL_ID,
    ts: state.pollMessageTs,
    text: "🍽️ Friday Lunch Vote",
    blocks: buildPollBlocks(),
  });
}

// Time vote handlers
TIME_OPTIONS.forEach((time) => {
  app.action(`vote_time_${time.replace(/[^a-zA-Z0-9]/g, "_")}`, async ({ ack, body, client }) => {
    await ack();
    if (!state.pollOpen) return;
    const userId = body.user.id;
    const chosenTime = body.actions[0].value;
    for (const t of TIME_OPTIONS) {
      if (state.votes.times[t]) state.votes.times[t].delete(userId);
    }
    if (!state.votes.times[chosenTime]) state.votes.times[chosenTime] = new Set();
    state.votes.times[chosenTime].add(userId);
    state.voters.add(userId);
    await updatePoll(client);
    await client.chat.postEphemeral({
      channel: process.env.CHANNEL_ID,
      user: userId,
      text: `✅ You voted for *${chosenTime}*!`,
    });
  });
});

// Suggestion vote handler
app.action(/^vote_suggestion_/, async ({ ack, body, client }) => {
  await ack();
  if (!state.pollOpen) return;
  const userId = body.user.id;
  const chosenName = body.actions[0].value;
  for (const s of state.suggestions) {
    s.votes.delete(userId);
    if (s.name === chosenName) s.votes.add(userId);
  }
  state.voters.add(userId);
  await updatePoll(client);
  await client.chat.postEphemeral({
    channel: process.env.CHANNEL_ID,
    user: userId,
    text: `✅ You voted for *${chosenName}*!`,
  });
});

// Open suggestion modal
app.action("open_suggest_modal", async ({ ack, body, client }) => {
  await ack();
  await client.views.open({
    trigger_id: body.trigger_id,
    view: {
      type: "modal",
      callback_id: "submit_suggestion",
      title: { type: "plain_text", text: "Suggest a Restaurant" },
      submit: { type: "plain_text", text: "Submit" },
      close: { type: "plain_text", text: "Cancel" },
      blocks: [
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: "Suggest a spot for Friday lunch! Must be within *1 mile of campus* and fit *10+ people*.",
          },
        },
        {
          type: "input",
          block_id: "restaurant_name",
          label: { type: "plain_text", text: "Restaurant Name" },
          element: {
            type: "plain_text_input",
            action_id: "name_input",
            placeholder: { type: "plain_text", text: "e.g. In-N-Out Burger" },
          },
        },
        {
          type: "input",
          block_id: "restaurant_notes",
          optional: true,
          label: { type: "plain_text", text: "Why should we go? (optional)" },
          element: {
            type: "plain_text_input",
            action_id: "notes_input",
            multiline: true,
            placeholder: {
              type: "plain_text",
              text: "Great for groups, 0.5 miles away...",
            },
          },
        },
      ],
    },
  });
});

// Handle suggestion submission
app.view("submit_suggestion", async ({ ack, body, view, client }) => {
  await ack();
  const userId = body.user.id;
  const name = view.state.values.restaurant_name.name_input.value.trim();
  const notes = view.state.values.restaurant_notes.notes_input.value?.trim() || "";

  if (state.suggestions.some((s) => s.name.toLowerCase() === name.toLowerCase())) {
    await client.chat.postEphemeral({
      channel: process.env.CHANNEL_ID,
      user: userId,
      text: `⚠️ *${name}* is already on the list! Scroll up to vote for it.`,
    });
    return;
  }

  state.suggestions.push({ name, notes, suggestedBy: userId, votes: new Set() });
  await updatePoll(client);
  await client.chat.postEphemeral({
    channel: process.env.CHANNEL_ID,
    user: userId,
    text: `✨ *${name}* has been added to the poll! Others can now vote for it.`,
  });
});

// Announce results
async function announceResults() {
  state.pollOpen = false;

  let winningTime = null;
  let maxTimeVotes = 0;
  for (const [time, voters] of Object.entries(state.votes.times)) {
    if (voters.size > maxTimeVotes) {
      maxTimeVotes = voters.size;
      winningTime = time;
    }
  }

  let winningRestaurant = null;
  let maxRestaurantVotes = 0;
  for (const s of state.suggestions) {
    if (s.votes.size > maxRestaurantVotes) {
      maxRestaurantVotes = s.votes.size;
      winningRestaurant = s.name;
    }
  }

  const winner = state.suggestions.find((s) => s.name === winningRestaurant);

  await app.client.chat.postMessage({
    channel: process.env.CHANNEL_ID,
    text: "🎉 Friday Lunch results are in!",
    blocks: [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: "🎉 FRIDAY LUNCH — THE RESULTS ARE IN!",
          emoji: true,
        },
      },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `The people have spoken! Here's the plan for Friday:\n\n*🕐 Time:* ${winningTime || "No votes cast"} _(${maxTimeVotes} vote${maxTimeVotes !== 1 ? "s" : ""})_\n*🍴 Restaurant:* ${winningRestaurant || "No suggestions made"} _(${maxRestaurantVotes} vote${maxRestaurantVotes !== 1 ? "s" : ""})_${winner?.notes ? `\n_"${winner.notes}"_` : ""}\n\n*Total participants: ${state.voters.size}*\n\nSee you all there! 🙌`,
        },
      },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: "_Results determined by majority vote. Democracy wins! 🗳️_",
        },
      },
    ],
  });
}

// Scheduled jobs
cron.schedule("0 10 * * 1", () => {
  console.log("Sending Friday Lunch poll...");
  sendFridayLunchPoll();
}, { timezone: "America/Los_Angeles" });

cron.schedule("59 23 * * 4", () => {
  console.log("Announcing results...");
  announceResults();
}, { timezone: "America/Los_Angeles" });

cron.schedule("0 8 * * 5", async () => {
  await app.client.chat.postMessage({
    channel: process.env.CHANNEL_ID,
    text: "🍽️ *Today is the day! Friday Lunch is happening — see you all there!* 🎉",
  });
}, { timezone: "America/Los_Angeles" });

// Manual commands
app.command("/fridaylunch", async ({ command, ack, respond }) => {
  await ack();
  if (command.text === "poll") {
    await sendFridayLunchPoll();
    await respond("✅ Poll sent!");
  } else if (command.text === "results") {
    await announceResults();
    await respond("✅ Results announced!");
  } else {
    await respond("Usage: `/fridaylunch poll` or `/fridaylunch results`");
  }
});

(async () => {
  await app.start();
  console.log("⚡ Friday Lunch Bot is running!");
  console.log("Poll fires every Monday at 10:00 AM");
  console.log("Results announced every Thursday at 11:59 PM");
})();