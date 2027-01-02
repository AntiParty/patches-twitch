# FinalsRS Bot - Commands Reference

Complete guide to all available commands for THE FINALS Twitch bot.

---

## 📊 Rank & Stats Commands

### `!rank` or `!r`

Shows your current rank and RS in THE FINALS.

**Example Output:**

```
@User, current rank is 48,234 RS in Diamond 1
```

**With Goal Set:**

```
@User, current rank is 48,234 RS in Diamond 1. 18,234 RS away from rank #100 (Ruby)
```

### `!record`

Shows your session progress (RS gained/lost since stream started).

If you use the Finals.ID app and your stats are public, `!record` uses your RS from Finals.ID. Otherwise it uses the ranked leaderboard.

Player data from [Finals.ID](https://finals.id), licensed CC BY-NC-SA 4.0.

**Example Output:**

```
@User, session progress: +2,341 RS (started at 45,893 RS)
```

---

### `!peak <player>`

Shows peak rank for a player across all seasons.

**Usage:**

```
!peak                    # Your peak rank
!peak PlayerName#1234    # Another player's peak
```

**Example Output:**

```
@User, peak rank: #234 Ruby (52,100 RS) in Season 7
```

---

## 🎯 Goal Commands

### `!goal <rank>`

Set a rank goal to track your progress.

**Usage:**

```
!goal 100        # Set goal to reach rank #100
!goal            # View current goal progress
```

**Example Output (Setting):**

```
@User, goal set to rank #100 (Ruby)! You need to climb 423 ranks and gain 18,234 RS. Let's go! 💪
```

**Example Output (Viewing):**

```
@User, Goal: Rank #100 (Ruby) | Current: #523 (Diamond 1, 48,234 RS) | 423 ranks to go, need 18,234 RS | Progress: 15.3%
```

**Aliases:** `!setgoal`, `!target`

---

## 🔗 Account Management

### `!link <player>`

Link your THE FINALS account to the bot.

**Usage:**

```
!link PlayerName#1234
```

**Example Output:**

```
@User, successfully linked to PlayerName#1234
```

---

### `!unlink`

Unlink your THE FINALS account from the bot.

**Example Output:**

```
@User, account unlinked successfully
```

---

## Twitch Channel Points Predictions

Predictions are available to Twitch Affiliates and Partners. Existing bot
commands continue working without any permission change, but the broadcaster
must visit `https://finalsrs.com/reauth` once before prediction start, end, or
cancel commands can use the required `channel:manage:predictions` permission.

### Broadcaster: manage presets

```text
!preset p add ranked | Will we win this match? | Yes | No | 120
!preset p list
!preset p show ranked
!preset p delete ranked
```

- The alias is chosen by the broadcaster and must be one word using letters,
  numbers, `_`, or `-`.
- Adding an existing alias overwrites that preset.
- Presets support 2-5 unique outcomes.
- Duration is optional, defaults to 120 seconds, and must be 30-1800 seconds.
- Alias, title, and outcomes are checked against the bot's blocked words,
  phrases, and regular expressions. Rejected content is not saved.

### Broadcaster or moderator: operate predictions

```text
!start p ranked
!end p 2
!end p No
!cancel p
```

- `!end p` accepts either the one-based outcome number or exact outcome text,
  matched case-insensitively.
- `!cancel p` refunds participating viewers through Twitch.
- The bot queries Twitch for the current active or locked prediction, so end and
  cancel continue working after a bot or server restart.
- Moderators initiate the operation using the broadcaster's authorization, so
  moderators remain able to vote.

### Automatic ranked predictions (early access)

Automatic ranked predictions are currently available to active subscribers and
approved test roles (`subscriber`, `tester`, `Staff`, and `admin`). Manual
prediction presets remain available separately.

Configure automatic predictions from the **Predictions** page in the dashboard:

- Enable or disable future automatic runs.
- Choose a 5, 8, 10, 15, 20, or 30 minute start delay.
- Set a 30-1800 second voting window.
- Set a question up to 45 characters.
- Configure 2-5 outcome labels and complete, non-overlapping RS delta ranges.

Automation starts only when the stream is live in **THE FINALS**, a linked
ranked player and starting RS are available, prediction authorization is valid,
and Twitch has no other active or locked prediction.

```text
!rankpred start
!rankpred status
!rankpred cancel
```

- `!rankpred start` bypasses only the configured timer. Every other safety check
  still applies.
- `!rankpred status` reports the current automatic prediction state.
- `!rankpred cancel` cancels the automatic prediction and refunds viewers.
- The broadcaster or a Twitch moderator may use these commands.
- FinalsRS stores the exact Twitch prediction and outcome IDs for each stream.
- Missing or unreliable starting RS, final RS, or outcome ranges cause a cancel
  and refund instead of a guessed result.
- FinalsRS never replaces or cancels a manual prediction to make room for
  automation.

---

## 🎨 Customization Commands

### `!editcmd <command> [response]`

Customize bot responses.

**Usage:**

```
!editcmd rank @{username} is #{rank} ({score} RS) in {league}
!editcmd record Session gain: {gain} RS
!editcmd peak Peak: #{rank} {league} in {season}
```

**Available Variables**

| Variable     | Description                               |
| :----------- | :---------------------------------------- |
| `{username}` | User's display name                       |
| `{rank}`     | Rank number (e.g. 500)                    |
| `{score}`    | Rank Score (RS)                           |
| `{league}`   | League (e.g. Diamond 1)                   |
| `{gain}`     | Session RS gain/loss (Only for `!record`) |
| `{season}`   | Season number (Only for `!peak`)          |

---

## ℹ️ Information Commands

### `!commands`

Lists all available commands.

---

### `!drops` or `!drop`

Shows currently active Twitch drops for THE FINALS and a link to link your accounts.

**Example Output:**

```
Current Finals Drops: S7 Pro Circuit Week 1 (2h) | S7 Pro Circuit Week 2 (4h) | Ends: 2026-02-15 | Be sure to Link your account to get drops here: https://id.embark.games/id/connected-platforms
```

---

### `!help [command]`

Get help for a specific command.

**Usage:**

```
!help            # General help
!help rank       # Help for !rank command
!help goal       # Help for !goal command
```

---

### `!predict` or `!cutoff`

Predicts the T500 leaderboard cutoff. If no days are provided, it automatically predicts the cutoff for the end of the current season. Accounts for end-of-season "rushes".

**Usage:**

```
!predict        # Predict cutoff for the end of the season
!predict 7      # Predict cutoff in 7 days
```

---

## 📝 Command Aliases

Many commands have shorter aliases for quick access:

| Command | Aliases               |
| ------- | --------------------- |
| `!rank` | `!r`                  |
| `!goal` | `!setgoal`, `!target` |

---

## 💡 Tips & Best Practices

### For Streamers:

1. **Set a goal** at the start of your stream with `!goal <rank>`
2. **Customize responses** to match your brand with `!editcmd`
3. **Check progress** regularly with `!rank` to show viewers your journey
4. **Link your account** first with `!link PlayerName#1234`

### For Viewers:

1. Use `!rank` to see the streamer's current rank
2. Use `!goal` to see how close they are to their target
3. Use `!peak` to see their all-time best performance

---

## 🎯 Example Workflow

**Starting a Stream:**

```
1. !link PlayerName#1234          # Link your account (first time only)
2. !goal 100                       # Set today's goal
3. !rank                           # Show starting rank
```

**During Stream:**

```
!rank                              # Check current rank
!goal                              # Check goal progress
!record                            # See session progress
```

**End of Stream:**

```
!rank                              # Final rank
!record                            # Total session gains
!goal                              # Did you hit your goal?
```

---

## 🚀 Advanced Features

### Custom Response Templates

Create dynamic responses that change based on your stats:

**Example 1: Motivational Rank Response**

```
!editcmd rank @{username} is at {rankScore} RS in {league}! Keep grinding! 💪
```

**Example 2: Goal-Focused Response**

```
!editcmd rank Current: {rankScore} RS | Goal: Rank #100 | Let's get it!
```

**Example 3: Detailed Stats**

```
!editcmd rank #{rank} {league} ({rankScore} RS) | Grinding to the top!
```

---

## ❓ FAQ

**Q: How often does the leaderboard update?**
A: The bot caches leaderboard data every 45 minutes.

**Q: Can I track multiple accounts?**
A: Currently, only one account can be linked per channel.

**Q: What happens if I achieve my goal?**
A: The bot will celebrate your achievement! You can then set a new goal.

**Q: Can viewers use these commands?**
A: Yes! Most commands are available to all viewers. Only admin commands are restricted.

**Q: How do I reset my custom responses?**
A: Use `!editcmd <command>` without a response to reset to default.

---

## 🆘 Support

If you encounter issues or have questions:

1. Check this documentation
2. Contact the bot developer
3. Visit the bot's website for more information

---

**Last Updated:** January 2026
**Bot Version:** 1.1.0
