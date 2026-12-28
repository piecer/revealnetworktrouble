package com.checknetwork.app;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.DashPathEffect;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PointF;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.widget.AdapterView;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.LinearLayout;
import android.widget.Spinner;
import android.widget.TextView;
import androidx.core.view.ViewCompat;
import com.checknetwork.app.core.TopologyGraphModel;
import com.checknetwork.app.core.TopologyGraphModel.Node;
import com.checknetwork.app.core.TopologyGraphModel.Route;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.BooleanSupplier;

/** Fixed-cost native Canvas plus bounded, keyboard/screen-reader usable selectors and inspector. */
public final class TopologyGraphView extends LinearLayout {
    private final TopologyGraphModel model;
    private final BooleanSupplier owner;
    private final Spinner routes,nodes,contributions;
    private final CheckBox hide,includePartial;
    private final TextView status,details;
    private final GraphCanvas graph;
    private TopologyGraphModel.Projection projection;
    private TopologyGraphModel.Comparison comparison;
    private final Map<String,TopologyGraphModel.SharedNode> sharedNodes=new HashMap<>();
    private String contributionGroup;
    private int selectedRoute=-1,selectedNode;
    private boolean changing;

    public TopologyGraphView(Context context,TopologyGraphModel model,BooleanSupplier owner) {
        super(context);this.model=model;this.owner=owner;setOrientation(VERTICAL);setTag("topology_graph");
        TextView title=text(context.getString(R.string.topology_heading));title.setTextSize(20);ViewCompat.setAccessibilityHeading(title,true);addView(title);
        routes=spinner("topology_routes",R.string.topology_routes);
        List<String> choices=new ArrayList<>();choices.add(context.getString(R.string.topology_comparison_all));
        for(Route route:model.routes())choices.add(routeLabel(route)+" · "+eligibility(route));
        // A sole interrupted route is equivalent to its combined view; preserve its diagnostic default.
        if(model.routes().size()==1&&model.routes().get(0).eligibility()==TopologyGraphModel.Eligibility.DIAGNOSTIC_PARTIAL)selectedRoute=0;
        List<String> shortChoices=new ArrayList<>();shortChoices.add(context.getString(R.string.topology_comparison_all));
        for(Route route:model.routes())shortChoices.add(shortRoute(route)+" · "+eligibility(route));
        routes.setAdapter(adapter(shortChoices,choices));routes.setSelection(selectedRoute+1);addView(routes);
        includePartial=new CheckBox(context);includePartial.setTag("topology_include_partial");includePartial.setText(R.string.topology_comparison_include_partial);includePartial.setTextColor(Color.WHITE);includePartial.setChecked(true);addView(includePartial);
        hide=new CheckBox(context);hide.setTag("topology_hide");hide.setText(R.string.topology_hide_unknown);hide.setTextColor(Color.WHITE);addView(hide);
        status=text("");status.setTag("topology_status");addView(status);
        graph=new GraphCanvas(context);graph.setTag("topology_canvas");addView(graph,new LayoutParams(LayoutParams.MATCH_PARENT,dp(360)));
        LinearLayout tools=new LinearLayout(context);
        button(tools,"topology_zoom_in",R.string.topology_zoom_in,()->graph.zoom(1.25f));
        button(tools,"topology_zoom_out",R.string.topology_zoom_out,()->graph.zoom(.8f));
        button(tools,"topology_reset",R.string.topology_reset,graph::reset);addView(tools);
        addView(text(context.getString(R.string.topology_comparison_legend)));addView(text(context.getString(R.string.topology_help)));
        nodes=spinner("topology_nodes",R.string.topology_nodes);addView(nodes);
        contributions=spinner("topology_contributions",R.string.topology_comparison_contributions);addView(contributions);
        details=text("");details.setTag("topology_details");details.setTextIsSelectable(true);addView(details);
        routes.setOnItemSelectedListener(listener(position->{if(position!=routes.getSelectedItemPosition()||position-1==selectedRoute)return;selectedRoute=position-1;rebuild();}));
        hide.setOnCheckedChangeListener((button,checked)->{if(active())rebuild();});
        includePartial.setOnCheckedChangeListener((button,checked)->{if(active()&&selectedRoute<0)rebuild();});
        nodes.setOnItemSelectedListener(listener(position->{if(!changing&&position==nodes.getSelectedItemPosition())select(position,false);}));
        contributions.setOnItemSelectedListener(listener(position->{
            if(changing||position!=contributions.getSelectedItemPosition()||projection.nodes().isEmpty())return;
            var group=group(projection.nodes().get(selectedNode));
            if(position<group.observations().size()){
                int index=projection.nodes().indexOf(group.observations().get(position));if(index!=selectedNode)select(index,true);
            }
        }));
        rebuild();
    }
    private boolean active(){return isAttachedToWindow()&&owner.getAsBoolean();}
    private TextView text(String value){TextView t=new TextView(getContext());t.setText(value);t.setTextColor(Color.rgb(224,233,242));t.setTextSize(14);t.setPadding(0,dp(6),0,dp(6));return t;}
    private Spinner spinner(String tag,int label){Spinner s=new Spinner(getContext(),Spinner.MODE_DIALOG);s.setTag(tag);s.setPrompt(getContext().getString(label));s.setContentDescription(getContext().getString(label));s.setMinimumHeight(dp(48));s.setSaveEnabled(false);return s;}
    private ArrayAdapter<String> adapter(List<String> values){return adapter(values,values);}
    private ArrayAdapter<String> adapter(List<String> selected,List<String> choices){
        return new ArrayAdapter<>(getContext(),android.R.layout.simple_spinner_item,selected){
            private View row(int position,View recycled,boolean dropdown){
                TextView t=recycled instanceof TextView?(TextView)recycled:new TextView(getContext());
                t.setText((dropdown?choices:selected).get(position));t.setTextColor(Color.WHITE);t.setTextSize(14);t.setSingleLine(false);t.setEllipsize(null);
                t.setMinHeight(dp(48));t.setGravity(android.view.Gravity.CENTER_VERTICAL);t.setPadding(dp(8),dp(8),dp(8),dp(8));
                t.setLayoutParams(new android.view.ViewGroup.LayoutParams(LayoutParams.MATCH_PARENT,LayoutParams.WRAP_CONTENT));return t;
            }
            @Override public View getView(int position,View recycled,android.view.ViewGroup parent){return row(position,recycled,false);}
            @Override public View getDropDownView(int position,View recycled,android.view.ViewGroup parent){return row(position,recycled,true);}
        };
    }
    private AdapterView.OnItemSelectedListener listener(java.util.function.IntConsumer consumer){return new AdapterView.OnItemSelectedListener(){public void onNothingSelected(AdapterView<?> p){}public void onItemSelected(AdapterView<?> p,View v,int position,long id){if(active())consumer.accept(position);}};}
    private void button(LinearLayout parent,String tag,int label,Runnable action){Button b=new Button(getContext());b.setTag(tag);b.setAllCaps(false);b.setText(label);b.setMinWidth(0);b.setMinimumWidth(0);b.setMinHeight(dp(48));b.setOnClickListener(v->{if(active())action.run();});parent.addView(b,new LayoutParams(0,LayoutParams.WRAP_CONTENT,1));}
    private String routeLabel(Route r){return getContext().getString(R.string.topology_route,r.resultIndex()+1,r.target(),r.attempt());}
    private String shortRoute(Route r){return getContext().getString(R.string.topology_comparison_individual,r.resultIndex()+1,r.attempt());}
    private String eligibility(Route r){return getContext().getString(switch(r.eligibility()){
        case COMPLETED -> R.string.topology_comparison_completed;
        case DIAGNOSTIC_PARTIAL -> R.string.topology_comparison_interrupted;
        case NO_OBSERVATIONS -> R.string.topology_comparison_empty;
    });}
    private void rebuild(){
        comparison=model.compare(selectedRoute,hide.isChecked(),includePartial.isChecked());projection=comparison.occurrences();selectedNode=0;includePartial.setEnabled(selectedRoute<0);
        sharedNodes.clear();for(var group:comparison.nodes())sharedNodes.put(group.id(),group);contributionGroup=null;
        StringBuilder summary=new StringBuilder();
        if(selectedRoute<0){
            int completed=0,partial=0,empty=0;
            for(Route r:model.routes())switch(r.eligibility()){case COMPLETED -> completed++;case DIAGNOSTIC_PARTIAL -> partial++;case NO_OBSERVATIONS -> empty++;}
            summary.append(getContext().getString(R.string.topology_comparison_inventory,completed,partial,empty));
            if(partial>0)summary.append('\n').append(getContext().getString(includePartial.isChecked()?R.string.topology_comparison_partial_scope:R.string.topology_comparison_excluded));
        }
        if(selectedRoute>=0){Route route=model.routes().get(selectedRoute);
            if(route.eligibility()==TopologyGraphModel.Eligibility.DIAGNOSTIC_PARTIAL)summary.append(getContext().getString(R.string.topology_partial)).append('\n').append(getContext().getString(R.string.topology_partial_explanation));
            else if(route.eligibility()==TopologyGraphModel.Eligibility.COMPLETED)summary.append(getContext().getString(R.string.topology_completed,getContext().getString(route.reached()?R.string.topology_yes:R.string.topology_no)));
            if(!route.error().isEmpty()||!route.message().isEmpty())summary.append('\n').append(getContext().getString(R.string.topology_diagnostic,route.error(),route.message()));
            else if(!route.resultError().isEmpty()||!route.resultMessage().isEmpty())summary.append('\n').append(getContext().getString(R.string.topology_result_diagnostic,route.resultError(),route.resultMessage()));
        }
        if(projection.nodes().isEmpty())summary.append('\n').append(getContext().getString(R.string.topology_no_observations));
        summary.append('\n').append(getContext().getString(R.string.topology_comparison_coverage,comparison.nodes().size(),projection.nodes().size(),projection.totalNodes(),projection.edges().size(),projection.totalLinks(),projection.totalNodes()-projection.nodes().size(),projection.totalLinks()-projection.edges().size()));
        if(projection.truncated())summary.append('\n').append(getContext().getString(R.string.topology_limited));
        status.setText(summary.toString().strip());
        List<String> labels=new ArrayList<>();for(Node n:projection.nodes())labels.add(shortRoute(model.routes().get(n.route()))+" · TTL "+ttl(n)+" · "+nodeLabel(n));
        changing=true;nodes.setAdapter(adapter(labels));nodes.setSelection(0);changing=false;
        nodes.setEnabled(!labels.isEmpty());graph.reset();updateDetails();
    }
    private String ttl(Node n){return n.ttlMin()==n.ttlMax()?String.valueOf(n.ttlMin()):n.ttlMin()+"–"+n.ttlMax();}
    private String nodeLabel(Node n){return n.unknown()?getContext().getString(R.string.topology_unknown,n.span()):n.address();}
    private String rtt(Node n){return n.rttMs()==null?getContext().getString(R.string.topology_rtt_missing):getContext().getString(n.aggregateRtt()?R.string.topology_rtt_mean:R.string.topology_rtt,String.format(Locale.ROOT,"%.2f",n.rttMs()));}
    private void select(int index,boolean sync){if(!active()||index<0||index>=projection.nodes().size())return;selectedNode=index;if(sync)nodes.setSelection(index);updateDetails();graph.invalidate();}
    private TopologyGraphModel.SharedNode group(Node n){return sharedNodes.get(comparison.displayIds().get(n.id()));}
    private String range(TopologyGraphModel.SharedNode group){
        double min=Double.POSITIVE_INFINITY,max=Double.NEGATIVE_INFINITY;
        for(Node n:group.observations())if(n.rttMs()!=null){min=Math.min(min,n.rttMs());max=Math.max(max,n.rttMs());}
        return min==Double.POSITIVE_INFINITY?getContext().getString(R.string.topology_rtt_missing):String.format(Locale.ROOT,"%.2f–%.2f ms",min,max);
    }
    private void updateDetails(){
        if(projection.nodes().isEmpty()){details.setText(R.string.topology_no_observations);contributions.setVisibility(GONE);return;}
        Node n=projection.nodes().get(selectedNode);var group=group(n);Route route=model.routes().get(n.route());
        changing=true;
        if(!group.id().equals(contributionGroup)){
            List<String> labels=new ArrayList<>();for(Node observation:group.observations())labels.add(shortRoute(model.routes().get(observation.route()))+" · "+rtt(observation));
            contributions.setAdapter(adapter(labels));contributionGroup=group.id();
        }
        contributions.setSelection(group.observations().indexOf(n));contributions.setVisibility(group.observations().size()>1?VISIBLE:GONE);changing=false;
        int missing=0;for(Node observation:group.observations())if(observation.rttMs()==null)missing++;
        String shared=group.observations().size()>1?getContext().getString(R.string.topology_comparison_shared,group.observations().size(),range(group),missing)+"\n":"";
        details.setText(shared+getContext().getString(R.string.topology_node_details,routeLabel(route),ttl(n),n.position(),nodeLabel(n),rtt(n))+"\n"+eligibility(route));
    }
    private int dp(float value){return Math.round(value*getResources().getDisplayMetrics().density);}
    TopologyGraphModel.Projection projectionForTests(){return projection;}
    int selectedRouteForTests(){return selectedRoute;}
    PointF nodePointForTests(int i){return graph.screen(projection.nodes().get(i).id());}

    private final class GraphCanvas extends View {
        private static final int BACKGROUND=0xff101b2c;
        private final Paint paint=new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Map<String,PointF> points=new LinkedHashMap<>();
        private float scale=1,fitScale=1,panX,panY,lastX,lastY;
        private String dragging;
        private boolean gesture;
        GraphCanvas(Context context){super(context);setFocusable(true);setContentDescription(context.getString(R.string.topology_canvas));setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_YES);}
        void reset(){
            points.clear();
            if(selectedRoute>=0){int position=0;for(Node n:projection.nodes())points.put(n.id(),new PointF(dp(75+position++*150),dp(65)));}
            else {
                // Compact ranges belong to several attempts. Position each occurrence in route
                // order without turning its display column into a measured TTL.
                Map<Integer,Integer> previous=new HashMap<>(),sizes=new HashMap<>(),slots=new HashMap<>();
                Map<String,Integer> columns=new HashMap<>();int largest=1;
                for(Node n:projection.nodes()){
                    int column=n.ttlMin();
                    if(n.ttlMin()!=n.ttlMax())column=Math.max(column,Math.max(n.position(),previous.getOrDefault(n.route(),-1)+1));
                    previous.put(n.route(),column);
                    String id=comparison.displayIds().get(n.id());
                    if(columns.putIfAbsent(id,column)==null)largest=Math.max(largest,sizes.merge(column,1,Integer::sum));
                }
                for(var group:comparison.nodes()){
                    int column=columns.get(group.id()),slot=slots.merge(column,1,Integer::sum)-1;
                    points.put(group.id(),new PointF(dp(75+column*150),dp(65+(slot+(largest-sizes.get(column))/2f)*100)));
                }
            }
            fit();invalidate();
        }
        private void fit(){
            float maxX=dp(150),maxY=dp(130);
            for(PointF p:points.values()){maxX=Math.max(maxX,p.x+dp(75));maxY=Math.max(maxY,p.y+dp(65));}
            // Fit the scene independently of interactive zoom limits. Reserve screen-space
            // room for the unscaled node rings; tiny viewports still get a positive scale.
            fitScale=Math.min(1,Math.min(Math.max(1,getWidth()-dp(40))/maxX,Math.max(1,getHeight()-dp(40))/maxY));
            scale=fitScale;
            panX=(getWidth()-maxX*scale)/2;panY=(getHeight()-maxY*scale)/2;
        }
        @Override protected void onSizeChanged(int w,int h,int oldw,int oldh){super.onSizeChanged(w,h,oldw,oldh);if(owner.getAsBoolean())fit();}
        PointF screen(String id){PointF p=points.get(comparison.displayIds().getOrDefault(id,id));return p==null?new PointF():new PointF(p.x*scale+panX,p.y*scale+panY);}
        // A fitted overview below the usual floor remains reachable without a zoom jump.
        void zoom(float factor){float next=Math.max(Math.min(.12f,fitScale),Math.min(4,scale*factor)),ratio=next/scale;panX=getWidth()/2f+(panX-getWidth()/2f)*ratio;panY=getHeight()/2f+(panY-getHeight()/2f)*ratio;scale=next;clampPan();invalidate();}
        private void clampPan(){float bound=dp(100000);panX=Math.max(-bound,Math.min(bound,panX));panY=Math.max(-bound,Math.min(bound,panY));}
        private int routeColor(int route){return Color.HSVToColor(new float[]{(route*67+173)%360,.58f,.95f});}
        private float radius(){return dp(15)*Math.max(.6f,Math.min(1.3f,scale));}
        private String edgeKey(TopologyGraphModel.Edge edge){return comparison.displayIds().get(edge.from())+"/"+comparison.displayIds().get(edge.to());}
        @Override protected void onDraw(Canvas canvas){
            super.onDraw(canvas);if(!active())return;canvas.drawColor(BACKGROUND);
            float radius=radius();
            Map<String,Integer> parallelCounts=new HashMap<>(),parallelSlots=new HashMap<>();
            for(var edge:projection.edges())parallelCounts.merge(edgeKey(edge),1,Integer::sum);
            for(TopologyGraphModel.Edge edge:projection.edges()){
                PointF from=screen(edge.from()),to=screen(edge.to());float dx=to.x-from.x,dy=to.y-from.y,length=(float)Math.hypot(dx,dy);if(length<1)continue;
                float ux=dx/length,uy=dy/length,curve=Math.min(dp(28),length*.2f);
                String key=edgeKey(edge);int count=parallelCounts.get(key),slot=parallelSlots.getOrDefault(key,0);parallelSlots.put(key,slot+1);
                if(count>1)curve+=(slot-(count-1)/2f)*Math.min(dp(24),dp(72)/(float)(count-1));
                float sx=from.x+ux*radius,sy=from.y+uy*radius,ex=to.x-ux*radius,ey=to.y-uy*radius;
                float cx=(sx+ex)/2-uy*curve,cy=(sy+ey)/2+ux*curve;
                paint.setColor(routeColor(edge.route()));paint.setStrokeWidth(dp(2));paint.setStyle(Paint.Style.STROKE);
                boolean partial=model.routes().get(edge.route()).eligibility()==TopologyGraphModel.Eligibility.DIAGNOSTIC_PARTIAL;
                paint.setPathEffect(partial?new DashPathEffect(edge.inferred()?new float[]{dp(6),dp(4),dp(2),dp(4)}:new float[]{dp(2),dp(5)},0):edge.inferred()?new DashPathEffect(new float[]{dp(6),dp(4)},0):null);
                Path path=new Path();path.moveTo(sx,sy);path.quadTo(cx,cy,ex,ey);canvas.drawPath(path,paint);paint.setPathEffect(null);
                double angle=Math.atan2(ey-cy,ex-cx);float arrow=dp(7);Path tip=new Path();tip.moveTo(ex,ey);tip.lineTo(ex-arrow*(float)Math.cos(angle-.5),ey-arrow*(float)Math.sin(angle-.5));tip.lineTo(ex-arrow*(float)Math.cos(angle+.5),ey-arrow*(float)Math.sin(angle+.5));tip.close();paint.setStyle(Paint.Style.FILL);canvas.drawPath(tip,paint);
            }
            // Labels are not shrunk with the scene. Crowded labels are omitted, never their inspector facts.
            List<android.graphics.RectF> occupied=new ArrayList<>();
            for(Node n:projection.nodes()){PointF p=screen(n.id());occupied.add(new android.graphics.RectF(p.x-radius-3,p.y-radius-3,p.x+radius+3,p.y+radius+3));}
            java.util.Set<String> drawn=new java.util.HashSet<>();
            for(int i=0;i<projection.nodes().size();i++){
                String shared=comparison.displayIds().get(projection.nodes().get(i).id());if(!drawn.add(shared))continue;
                Node n=projection.nodes().get(i);PointF p=screen(n.id());if(p.x<-100||p.x>getWidth()+100||p.y<-100||p.y>getHeight()+100)continue;
                var group=group(n);float sweep=360f/group.observations().size();int part=0;
                for(Node observation:group.observations()){
                    paint.setStyle(Paint.Style.FILL);paint.setColor(observation.rttMs()==null?0xff536478:observation.rttMs()<=20?0xff49d9b2:observation.rttMs()<=100?0xfff1c565:0xffff876e);
                    canvas.drawArc(p.x-radius,p.y-radius,p.x+radius,p.y+radius,-90+part*sweep,sweep,true,paint);
                    paint.setStyle(Paint.Style.STROKE);paint.setStrokeWidth(dp(2));paint.setColor(routeColor(observation.route()));float ring=radius+dp(3);
                    paint.setPathEffect(model.routes().get(observation.route()).eligibility()==TopologyGraphModel.Eligibility.DIAGNOSTIC_PARTIAL?new DashPathEffect(new float[]{dp(2),dp(3)},0):null);
                    canvas.drawArc(p.x-ring,p.y-ring,p.x+ring,p.y+ring,-90+part*sweep,sweep,false,paint);paint.setPathEffect(null);part++;
                }
                if(shared.equals(comparison.displayIds().get(projection.nodes().get(selectedNode).id()))){paint.setStyle(Paint.Style.STROKE);paint.setStrokeWidth(dp(2));paint.setColor(Color.WHITE);canvas.drawCircle(p.x,p.y,radius+dp(6),paint);}
                paint.setStyle(Paint.Style.FILL);
                paint.setTextAlign(Paint.Align.CENTER);paint.setTextSize(dp(10));paint.setColor(Color.WHITE);
                String caption=n.unknown()?"?":ttl(n);
                if(n.ttlMin()!=n.ttlMax()&&paint.measureText(caption)>radius*1.8f)caption="…";
                canvas.drawText(caption,p.x,p.y+dp(3),paint);
                String label=nodeLabel(n);if(label.length()>22)label=label.substring(0,21)+"…";
                paint.setTextSize(dp(11));float width=paint.measureText(label)+dp(8);float y=p.y+radius+dp(18);
                android.graphics.RectF box=new android.graphics.RectF(p.x-width/2,y-dp(12),p.x+width/2,y+dp(17));boolean collision=false;
                for(android.graphics.RectF other:occupied)if(android.graphics.RectF.intersects(box,other)){collision=true;break;}
                if(!collision&&box.left>=0&&box.right<=getWidth()&&box.bottom<=getHeight()){occupied.add(box);canvas.drawText(label,p.x,y,paint);paint.setColor(0xffa7bacd);String latency=group.observations().size()>1?range(group):n.rttMs()==null?"—":String.format(Locale.ROOT,n.aggregateRtt()?"~%.1f ms":"%.1f ms",n.rttMs());canvas.drawText(latency,p.x,y+dp(14),paint);}
            }
        }
        private int hit(float x,float y){int best=-1;float distance=dp(30);for(int i=0;i<projection.nodes().size();i++){PointF p=screen(projection.nodes().get(i).id());float d=(float)Math.hypot(x-p.x,y-p.y);if(d<distance){distance=d;best=i;}}return best;}
        @Override public boolean onTouchEvent(MotionEvent event){
            if(!active()){gesture=false;dragging=null;return false;}
            float x=event.getX(),y=event.getY();if(!Float.isFinite(x)||!Float.isFinite(y))return false;
            switch(event.getActionMasked()){
                case MotionEvent.ACTION_DOWN -> {gesture=true;lastX=x;lastY=y;int hit=hit(x,y);dragging=hit<0?null:comparison.displayIds().get(projection.nodes().get(hit).id());if(hit>=0)select(hit,true);requestFocus();getParent().requestDisallowInterceptTouchEvent(true);return true;}
                case MotionEvent.ACTION_MOVE -> {if(!gesture)return false;float dx=x-lastX,dy=y-lastY;if(dragging!=null){PointF p=points.get(dragging);if(p!=null){p.x=Math.max(-dp(100000),Math.min(dp(100000),p.x+dx/scale));p.y=Math.max(-dp(100000),Math.min(dp(100000),p.y+dy/scale));}}else{panX+=dx;panY+=dy;clampPan();}lastX=x;lastY=y;invalidate();return true;}
                case MotionEvent.ACTION_UP,MotionEvent.ACTION_CANCEL -> {if(!gesture)return false;gesture=false;dragging=null;getParent().requestDisallowInterceptTouchEvent(false);if(event.getActionMasked()==MotionEvent.ACTION_UP)performClick();return true;}
                default -> {return gesture;}
            }
        }
        @Override public boolean performClick(){if(!active())return false;super.performClick();return true;}
        @Override public boolean onKeyDown(int code,KeyEvent event){if(!active())return false;switch(code){case KeyEvent.KEYCODE_DPAD_LEFT -> select(Math.max(0,selectedNode-1),true);case KeyEvent.KEYCODE_DPAD_RIGHT -> select(Math.min(projection.nodes().size()-1,selectedNode+1),true);case KeyEvent.KEYCODE_PLUS,KeyEvent.KEYCODE_EQUALS -> zoom(1.25f);case KeyEvent.KEYCODE_MINUS -> zoom(.8f);case KeyEvent.KEYCODE_DPAD_UP -> {panY+=dp(30);clampPan();invalidate();}case KeyEvent.KEYCODE_DPAD_DOWN -> {panY-=dp(30);clampPan();invalidate();}default -> {return super.onKeyDown(code,event);}}return true;}
        @Override protected void onDetachedFromWindow(){gesture=false;dragging=null;super.onDetachedFromWindow();}
    }
}
