<!-- agent-changelog-start: Hapstack changelog policy v7 -->

## Changelog

> Hapstack changelog policy, version 7. Hapstack updates this section automatically while its text is unchanged. To customize it, edit it here; Hapstack then leaves it alone and offers updates for you to review.

CHANGELOG.md is a short public summary for people who use the product. Create the
file if it is missing.

Adding and editing entries under Unreleased is routine work and needs no
approval. When an entry qualifies, add it in the same change as the work it describes.

### What to record

Include changes that make a meaningful difference to how people use, access, or
rely on the product. Skip routine maintenance, packaging, and minor polish with
no concrete user impact. If nothing qualifies, skip the entry.

Group Unreleased and new release entries under **New**, **Improved**, and
**Fixed**, in that order, omitting empty sections. Put new capabilities under
New, changes to existing behavior (including removals) under Improved, and
corrections (including security fixes) under Fixed.

### How to write an entry

Write each entry so a reader understands it from that line alone, without
seeing the code:

- Start with the result: "You can now…", "Search now finds…", "Fixed a problem
  where…".
- Describe what changed in this product. Don't compare it to other products or
  tell the story of where the work came from. Name another product only if users
  need it to understand compatibility or an integration.
  Keep credits and source pins in their designated files. Put upstream research
  in PR descriptions or technical docs.
- Use the names people see in the product. Internal names such as functions,
  files, and libraries mean nothing to most readers; use them only when readers
  type or see them, such as a command in a developer tool.
- Describe a fix by the problem people saw, not its technical cause.
- Be specific. "Various bug fixes" tells the reader nothing; say what was fixed.
- Use plain words, and explain a technical term in a few words when you need one.
- Use one short entry per outcome. Combine changes that deliver the same outcome.
- Leave out how the work was done: tests, reviews, AI or agent involvement,
  ticket or PR numbers, commit hashes, people's names, file paths, and hostnames.
  Readers care what changed, and these details can expose private information.

State what changed and who or what it affects. Do not tell readers what to do.
Keep migration, update, and setup instructions in separate documentation or
support notices. For a security fix, say what is now protected without
describing how to attack it.

Record completed work only. Review released entries without changing them unless
the user explicitly requests a rewrite. Preserve release versions, dates,
meaningful history, and historical notices even when editing is authorized.

### Releases

Ordinary work leaves the version alone and adds qualifying entries under Unreleased. Prepare
a release when the user asks for one or when the project's versioning policy
calls for it. Use the version the user gives. Otherwise choose patch for fixes,
minor for new features, and major for breaking changes, following
the project's pre-1.0 and prerelease conventions, and say why you chose it.

At release, move the shipped entries into a new section headed with the version
and a YYYY-MM-DD date, and leave an empty Unreleased section above it. Use the
same writing rules for release notes and highlights. Ask before
creating tags, publishing releases, or deploying, because those reach people
outside the repository.

<!-- agent-changelog-end -->
