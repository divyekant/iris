<!--
  The step that a new user misses (issue 740): with no model, only the fixed
  rules read the mail, and the brief stays empty. The setup page and the brief
  show this note while mail waits for a model. Spec 1 section 7.4: the note says
  that a hosted model receives the mail text (issue 826).
-->
<div class="panel no-model" role="status">
  <p><strong>Iris needs a model to read the rest of your mail.</strong> Until you set one, the brief stays almost empty.</p>
  <p>At the terminal, run one of these commands:</p>
  <ul>
    <li>For a model on this machine: <code>iris model set local &lt;base-url&gt; &lt;model&gt;</code>. No mail text leaves this machine.</li>
    <li>
      For Anthropic: <code>iris model set anthropic &lt;model&gt; --price-in &lt;usd&gt; --price-out &lt;usd&gt;</code>. Iris sends the text of your mail to Anthropic.
      Iris makes no call before you approve a budget.
    </li>
  </ul>
  <p>The README, "Understand the mail", gives each step.</p>
</div>

<style>
  .no-model {
    margin: 0 0 var(--space-12);
  }
  p {
    margin: 0 0 var(--space-3);
  }
  p:last-child {
    margin: 0;
    color: var(--color-text-muted);
  }
  ul {
    margin: 0 0 var(--space-3);
    padding-left: var(--space-6);
  }
  li {
    margin-bottom: var(--space-2);
  }
  li::marker {
    color: var(--color-primary);
  }
  code {
    overflow-wrap: anywhere;
  }
</style>
