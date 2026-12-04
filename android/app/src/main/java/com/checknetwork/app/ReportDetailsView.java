package com.checknetwork.app;

import android.content.Context;
import android.graphics.Typeface;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.core.view.ViewCompat;
import com.checknetwork.app.core.AnalysisPresentationRegistry;
import com.checknetwork.app.core.Report;
import java.util.ArrayList;
import java.util.List;
import java.util.function.BooleanSupplier;

/** Discloses safe report blocks only. Raw results have a separate owner and warning. */
final class ReportDetailsView extends LinearLayout {
    private enum Section {
        CHECKS("report_details_checks", R.string.report_details_show_checks, R.string.report_details_hide_checks),
        ANALYSIS("report_details_analysis", R.string.report_details_show_analysis, R.string.report_details_hide_analysis),
        SCOPE("report_details_scope", R.string.report_details_show_scope, R.string.report_details_hide_scope);

        final String tag;
        final int show, hide;
        Section(String tag, int show, int hide) { this.tag = tag; this.show = show; this.hide = hide; }
    }

    private final AnalysisPresentation presentation;
    private final BooleanSupplier current;
    private final List<List<AnalysisPresentation.Block>> analysis = new ArrayList<>();
    private final List<AnalysisPresentation.Block> scope = new ArrayList<>();
    private Button activeToggle;
    private Section activeSection;
    private LinearLayout panel;

    ReportDetailsView(Context context, AnalysisPresentation presentation, BooleanSupplier current) {
        super(context);
        this.presentation = presentation;
        this.current = current;
        setOrientation(VERTICAL);
        setSaveEnabled(false);
        setTag("report_details");

        // The registry emits a cause-led group per finding, then additional observations
        // (greetings, no known finding or analysis unavailable). Never infer identity from prose.
        boolean hasChecks = false;
        for (AnalysisPresentation.Block block : presentation.blocks()) {
            if (block.folded()) continue;
            if (block.key().equals("result_summary")) hasChecks = true;
            else if (AnalysisPresentationRegistry.semanticKeys().contains(block.key())) {
                if (block.key().equals("cause") || analysis.isEmpty()) analysis.add(new ArrayList<>());
                analysis.get(analysis.size() - 1).add(block);
            } else scope.add(block);
        }
        if (hasChecks) addToggle(Section.CHECKS);
        if (!analysis.isEmpty()) addToggle(Section.ANALYSIS);
        if (!scope.isEmpty()) addToggle(Section.SCOPE);
    }

    private void addToggle(Section section) {
        Button toggle = button(section.tag, section.show);
        setExpanded(toggle, section, false);
        toggle.setOnClickListener(ignored -> {
            if (!current.getAsBoolean()) return;
            if (toggle == activeToggle) {
                retirePanel();
                if (!isInTouchMode()) toggle.requestFocus();
            } else show(toggle, section);
        });
        addView(toggle);
    }

    private void show(Button toggle, Section section) {
        LinearLayout previous = panel;
        LinearLayout next = section == Section.ANALYSIS ? new AnalysisPager(getContext()) : new LinearLayout(getContext());
        next.setOrientation(VERTICAL);
        if (section == Section.CHECKS) {
            next.addView(text(getContext().getString(R.string.report_details_summary), true));
            List<String> rows = presentation.checkRows(getContext());
            if (rows.isEmpty()) next.addView(text(getContext().getString(R.string.report_details_empty_checks), false));
            for (String row : rows) next.addView(text(row, false));
        } else if (section == Section.SCOPE) {
            List<String> limits = presentation.coverageRows(getContext());
            if (!limits.isEmpty()) {
                next.addView(text(getContext().getString(R.string.report_coverage_heading), true));
                for (String row : limits) next.addView(text(row, false));
            }
            addBlocks(next, scope);
        }
        // Both the installed report and its active page must still own this publication.
        if (!current.getAsBoolean() || previous != panel) return;
        retirePanel();
        activeSection = section;
        activeToggle = toggle;
        panel = next;
        addView(next, indexOfChild(toggle) + 1);
        setExpanded(toggle, section, true);
        if (!isInTouchMode()) toggle.requestFocus();
    }

    /** Keep native focus and the short live heading stable; replace only the six supporting fields. */
    private final class AnalysisPager extends LinearLayout {
        private final TextView heading;
        private final Button back, forward;
        private final int fixedChildren;
        private int page;

        AnalysisPager(Context context) {
            super(context);
            setOrientation(VERTICAL);
            heading = text("", true);
            heading.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
            addView(heading);
            if (analysis.size() > 1) {
                LinearLayout nav = new LinearLayout(context);
                back = addStep(nav, "report_details_previous", R.string.report_details_previous, -1);
                forward = addStep(nav, "report_details_next", R.string.report_details_next, 1);
                addView(nav);
            } else { back = null; forward = null; }
            fixedChildren = getChildCount();
            display(0);
        }

        private Button addStep(LinearLayout nav, String tag, int label, int direction) {
            Button step = button(tag, label);
            step.setOnClickListener(v -> {
                if (!current.getAsBoolean() || panel != this) return;
                int target = page + direction;
                if (target >= 0 && target < analysis.size()) display(target);
            });
            nav.addView(step, new LayoutParams(0, LayoutParams.WRAP_CONTENT, 1));
            return step;
        }

        private void display(int index) {
            page = index;
            List<Report.FindingCode> codes = presentation.findingCodes();
            String title = getContext().getString(R.string.report_details_position, index + 1, analysis.size());
            if (index < codes.size()) title = getContext().getString(R.string.report_details_finding_title,
                    title, getContext().getString(ReportFindingCopy.observation(codes.get(index))));
            heading.setText(title);
            if (back != null) {
                boolean atFirst = index == 0, atLast = index + 1 == analysis.size();
                boolean focusBack = atLast && forward.hasFocus(), focusForward = atFirst && back.hasFocus();
                back.setEnabled(!atFirst);
                forward.setEnabled(!atLast);
                if (focusBack) back.requestFocus();
                if (focusForward) forward.requestFocus();
            }
            removeViews(fixedChildren, getChildCount() - fixedChildren);
            addBlocks(this, analysis.get(index));
        }
    }

    @Override protected void onDetachedFromWindow() {
        retirePanel();
        super.onDetachedFromWindow();
    }

    private void retirePanel() {
        if (panel == null) return;
        LinearLayout retiring = panel;
        panel = null;
        retiring.removeAllViews();
        removeView(retiring);
        setExpanded(activeToggle, activeSection, false);
        activeToggle = null;
        activeSection = null;
    }

    private void setExpanded(Button button, Section section, boolean expanded) {
        button.setText(expanded ? section.hide : section.show);
        ViewCompat.setStateDescription(button, getContext().getString(expanded ? R.string.raw_results_expanded : R.string.raw_results_collapsed));
    }

    private void addBlocks(LinearLayout parent, List<AnalysisPresentation.Block> blocks) {
        for (AnalysisPresentation.Block block : blocks) {
            int label = switch (block.key()) {
                case "report_context" -> R.string.report_details_context;
                case "local_limits" -> R.string.report_details_local_limits;
                case "enrichment_coverage" -> R.string.report_details_enrichment;
                case "compact_topology" -> R.string.report_details_topology;
                case "cause" -> R.string.report_details_cause;
                case "supporting_evidence" -> R.string.report_details_evidence;
                case "expectation" -> R.string.report_details_expectation;
                case "evidence_directness" -> R.string.report_details_directness;
                case "coverage_limitation" -> R.string.report_details_limitation;
                case "next_action" -> R.string.report_details_action;
                default -> 0;
            };
            parent.addView(text(label == 0 ? block.heading() : getContext().getString(label), true));
            parent.addView(text(block.body(), false));
        }
    }

    private TextView text(String value, boolean heading) {
        TextView text = new TextView(getContext());
        text.setText(value);
        text.setTextSize(heading ? 17 : 15);
        text.setTextColor(getContext().getColor(heading ? R.color.lime : R.color.ink));
        text.setPadding(0, dp(heading ? 8 : 2), 0, dp(4));
        if (heading) {
            text.setTypeface(null, Typeface.BOLD);
            ViewCompat.setAccessibilityHeading(text, true);
        }
        return text;
    }

    private Button button(String tag, int label) {
        Button button = new Button(getContext());
        button.setTag(tag);
        button.setAllCaps(false);
        button.setSingleLine(false);
        button.setText(label);
        button.setMinHeight(dp(48));
        button.setMinimumHeight(dp(48));
        return button;
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
}
