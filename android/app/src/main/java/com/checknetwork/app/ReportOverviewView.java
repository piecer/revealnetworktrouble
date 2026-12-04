package com.checknetwork.app;

import android.content.Context;
import android.graphics.Typeface;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.core.view.ViewCompat;
import com.checknetwork.app.core.CheckKind;
import java.util.ArrayList;
import java.util.List;

/** Read in order: who measured, conclusion, counts, observation, next check, scope. */
final class ReportOverviewView extends LinearLayout {
    ReportOverviewView(Context context, AnalysisPresentation presentation) {
        super(context);
        ReportOverview model = presentation.overview;
        setOrientation(VERTICAL);
        setTag("report_overview");
        line(this, "overview_source", context.getString(model.local() ? R.string.overview_source_local : R.string.overview_source_remote), 14, R.color.muted, false);
        int headlineColor = model.headline() == R.string.overview_attention || model.headline() == R.string.overview_local_issue ? R.color.danger : R.color.ink;
        TextView headline = line(this, "overview_headline", context.getString(model.headline()), 24, headlineColor, true);
        ViewCompat.setAccessibilityHeading(headline, true);
        line(this, "overview_counts", model.counts(context), 15, R.color.muted, false);
        String observation = model.observation(context);
        if (observation != null) line(this, "overview_observation", observation, 18, R.color.ink, true);

        LinearLayout next = new LinearLayout(context);
        next.setOrientation(VERTICAL);
        next.setBackgroundColor(context.getColor(R.color.background));
        next.setPadding(dp(12),dp(6),dp(12),dp(10));
        LayoutParams lp = new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT);
        lp.setMargins(0,dp(8),0,dp(4));
        addView(next, lp);
        ViewCompat.setAccessibilityHeading(line(next, null, context.getString(R.string.overview_next_label), 14, R.color.lime, true), true);
        line(next, "overview_next", context.getString(model.nextCheck()), 16, R.color.ink, false);

        List<String> scope = new ArrayList<>();
        if (model.greeting()) scope.add(context.getString(R.string.overview_greeting_scope));
        if (model.local() && model.checks().stream().anyMatch(c -> c.kind().supportsExpectedStatus())) scope.add(context.getString(R.string.overview_http_scope));
        if (model.local() && model.checks().stream().anyMatch(c -> c.kind() == CheckKind.TRACEROUTE && !c.untested())) scope.add(context.getString(R.string.overview_trace_scope));
        if (model.limitedEvidence()) scope.add(presentation.firstCoverageLabel(context));
        if (model.limitedEnrichment()) scope.add(context.getString(R.string.overview_enrichment));
        if (!scope.isEmpty()) line(this, "overview_scope", String.join("\n",scope), 15, R.color.muted, false);
    }

    private TextView line(LinearLayout parent, String tag, String text, int size, int color, boolean bold) {
        TextView view = new TextView(getContext());
        view.setTag(tag); view.setText(text); view.setTextSize(size); view.setTextColor(getContext().getColor(color));
        if (bold) view.setTypeface(null, Typeface.BOLD);
        view.setPadding(0,dp(4),0,dp(2));
        parent.addView(view, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT));
        return view;
    }
    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }
}
