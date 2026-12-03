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
    private final Spinner routes,nodes;
    private final CheckBox hide;
    private final TextView status,details;
    private final GraphCanvas graph;
    private TopologyGraphModel.Projection projection;
    private int selectedRoute=-1,selectedNode;
    private boolean changing;

    public TopologyGraphView(Context context,TopologyGraphModel model,BooleanSupplier owner) {
        super(context);this.model=model;this.owner=owner;setOrientation(VERTICAL);setTag("topology_graph");
        TextView title=text(context.getString(R.string.topology_heading));title.setTextSize(20);ViewCompat.setAccessibilityHeading(title,true);addView(title);
        routes=spinner("topology_routes",R.string.topology_routes);
        List<String> choices=new ArrayList<>();choices.add(context.getString(R.string.topology_all));
        for(Route route:model.routes())choices.add(routeLabel(route)+(route.eligibility()==TopologyGraphModel.Eligibility.DIAGNOSTIC_PARTIAL?" · "+context.getString(R.string.topology_partial):""));
        if(model.project(-1,false).nodes().isEmpty()) {selectedRoute=model.routes().isEmpty()?-1:0;for(Route route:model.routes())if(!route.nodes().isEmpty()) {selectedRoute=route.index();break;}}
        routes.setAdapter(adapter(choices));routes.setSelection(selectedRoute+1);addView(routes);
        hide=new CheckBox(context);hide.setTag("topology_hide");hide.setText(R.string.topology_hide_unknown);hide.setTextColor(Color.WHITE);addView(hide);
        status=text("");status.setTag("topology_status");addView(status);
        graph=new GraphCanvas(context);graph.setTag("topology_canvas");addView(graph,new LayoutParams(LayoutParams.MATCH_PARENT,dp(360)));
        LinearLayout tools=new LinearLayout(context);
        button(tools,"topology_zoom_in",R.string.topology_zoom_in,()->graph.zoom(1.25f));
        button(tools,"topology_zoom_out",R.string.topology_zoom_out,()->graph.zoom(.8f));
        button(tools,"topology_reset",R.string.topology_reset,graph::reset);addView(tools);
        addView(text(context.getString(R.string.topology_legend)));addView(text(context.getString(R.string.topology_help)));
        nodes=spinner("topology_nodes",R.string.topology_nodes);addView(nodes);
        details=text("");details.setTag("topology_details");details.setTextIsSelectable(true);addView(details);
        routes.setOnItemSelectedListener(listener(position->{if(position!=routes.getSelectedItemPosition()||position-1==selectedRoute)return;selectedRoute=position-1;rebuild();}));
        hide.setOnCheckedChangeListener((button,checked)->{if(active())rebuild();});
        nodes.setOnItemSelectedListener(listener(position->{if(!changing&&position==nodes.getSelectedItemPosition())select(position,false);}));
        rebuild();
    }
    private boolean active(){return isAttachedToWindow()&&owner.getAsBoolean();}
    private TextView text(String value){TextView t=new TextView(getContext());t.setText(value);t.setTextColor(Color.rgb(224,233,242));t.setTextSize(14);t.setPadding(0,dp(6),0,dp(6));return t;}
    private Spinner spinner(String tag,int label){Spinner s=new Spinner(getContext());s.setTag(tag);s.setContentDescription(getContext().getString(label));s.setMinimumHeight(dp(48));s.setSaveEnabled(false);return s;}
    private ArrayAdapter<String> adapter(List<String> values){ArrayAdapter<String>a=new ArrayAdapter<>(getContext(),android.R.layout.simple_spinner_item,values);a.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);return a;}
    private AdapterView.OnItemSelectedListener listener(java.util.function.IntConsumer consumer){return new AdapterView.OnItemSelectedListener(){public void onNothingSelected(AdapterView<?> p){}public void onItemSelected(AdapterView<?> p,View v,int position,long id){if(active())consumer.accept(position);}};}
    private void button(LinearLayout parent,String tag,int label,Runnable action){Button b=new Button(getContext());b.setTag(tag);b.setAllCaps(false);b.setText(label);b.setMinWidth(0);b.setMinimumWidth(0);b.setMinHeight(dp(48));b.setOnClickListener(v->{if(active())action.run();});parent.addView(b,new LayoutParams(0,LayoutParams.WRAP_CONTENT,1));}
    private String routeLabel(Route r){return getContext().getString(R.string.topology_route,r.resultIndex()+1,r.target(),r.attempt());}
    private void rebuild(){
        projection=model.project(selectedRoute,hide.isChecked());selectedNode=0;
        StringBuilder summary=new StringBuilder();
        if(selectedRoute>=0){Route route=model.routes().get(selectedRoute);
            if(route.eligibility()==TopologyGraphModel.Eligibility.DIAGNOSTIC_PARTIAL)summary.append(getContext().getString(R.string.topology_partial)).append('\n').append(getContext().getString(R.string.topology_partial_explanation));
            else if(route.eligibility()==TopologyGraphModel.Eligibility.COMPLETED)summary.append(getContext().getString(R.string.topology_completed,getContext().getString(route.reached()?R.string.topology_yes:R.string.topology_no)));
            if(!route.error().isEmpty()||!route.message().isEmpty())summary.append('\n').append(getContext().getString(R.string.topology_diagnostic,route.error(),route.message()));
            else if(!route.resultError().isEmpty()||!route.resultMessage().isEmpty())summary.append('\n').append(getContext().getString(R.string.topology_result_diagnostic,route.resultError(),route.resultMessage()));
        }
        if(projection.nodes().isEmpty())summary.append('\n').append(getContext().getString(R.string.topology_no_observations));
        summary.append('\n').append(getContext().getString(R.string.topology_coverage,projection.nodes().size(),projection.totalNodes(),projection.edges().size(),projection.totalLinks()));
        if(projection.truncated())summary.append('\n').append(getContext().getString(R.string.topology_limited));
        status.setText(summary.toString().strip());
        List<String> labels=new ArrayList<>();for(Node n:projection.nodes())labels.add(routeLabel(model.routes().get(n.route()))+" · TTL "+ttl(n)+" · "+nodeLabel(n));
        changing=true;nodes.setAdapter(adapter(labels));nodes.setSelection(0);changing=false;
        nodes.setEnabled(!labels.isEmpty());graph.reset();updateDetails();
    }
    private String ttl(Node n){return n.ttlMin()==n.ttlMax()?String.valueOf(n.ttlMin()):n.ttlMin()+"–"+n.ttlMax();}
    private String nodeLabel(Node n){return n.unknown()?getContext().getString(R.string.topology_unknown,n.span()):n.address();}
    private String rtt(Node n){return n.rttMs()==null?getContext().getString(R.string.topology_rtt_missing):getContext().getString(n.aggregateRtt()?R.string.topology_rtt_mean:R.string.topology_rtt,String.format(Locale.ROOT,"%.2f",n.rttMs()));}
    private void select(int index,boolean sync){if(!active()||index<0||index>=projection.nodes().size())return;selectedNode=index;if(sync)nodes.setSelection(index);updateDetails();graph.invalidate();}
    private void updateDetails(){if(projection.nodes().isEmpty()){details.setText(R.string.topology_no_observations);return;}Node n=projection.nodes().get(selectedNode);details.setText(getContext().getString(R.string.topology_node_details,routeLabel(model.routes().get(n.route())),ttl(n),n.position(),nodeLabel(n),rtt(n)));}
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
        void reset(){points.clear();Map<Integer,Integer> lanes=new LinkedHashMap<>();Map<Integer,Integer> positions=new HashMap<>();for(Node n:projection.nodes()){int lane=lanes.computeIfAbsent(n.route(),ignored->lanes.size());int position=positions.getOrDefault(n.route(),0);positions.put(n.route(),position+1);points.put(n.id(),new PointF(dp(75+position*150),dp(65+lane*100)));}fit();invalidate();}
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
        PointF screen(String id){PointF p=points.get(id);return p==null?new PointF():new PointF(p.x*scale+panX,p.y*scale+panY);}
        // A fitted overview below the usual floor remains reachable without a zoom jump.
        void zoom(float factor){float next=Math.max(Math.min(.12f,fitScale),Math.min(4,scale*factor)),ratio=next/scale;panX=getWidth()/2f+(panX-getWidth()/2f)*ratio;panY=getHeight()/2f+(panY-getHeight()/2f)*ratio;scale=next;clampPan();invalidate();}
        private void clampPan(){float bound=dp(100000);panX=Math.max(-bound,Math.min(bound,panX));panY=Math.max(-bound,Math.min(bound,panY));}
        private int routeColor(int route){return Color.HSVToColor(new float[]{(route*67+173)%360,.58f,.95f});}
        private float radius(){return dp(15)*Math.max(.6f,Math.min(1.3f,scale));}
        @Override protected void onDraw(Canvas canvas){
            super.onDraw(canvas);if(!active())return;canvas.drawColor(BACKGROUND);
            float radius=radius();
            for(TopologyGraphModel.Edge edge:projection.edges()){
                PointF from=screen(edge.from()),to=screen(edge.to());float dx=to.x-from.x,dy=to.y-from.y,length=(float)Math.hypot(dx,dy);if(length<1)continue;
                float ux=dx/length,uy=dy/length,curve=Math.min(dp(28),length*.2f);
                float sx=from.x+ux*radius,sy=from.y+uy*radius,ex=to.x-ux*radius,ey=to.y-uy*radius;
                float cx=(sx+ex)/2-uy*curve,cy=(sy+ey)/2+ux*curve;
                paint.setColor(routeColor(edge.route()));paint.setStrokeWidth(dp(2));paint.setStyle(Paint.Style.STROKE);
                paint.setPathEffect(edge.inferred()?new DashPathEffect(new float[]{dp(6),dp(4)},0):null);
                Path path=new Path();path.moveTo(sx,sy);path.quadTo(cx,cy,ex,ey);canvas.drawPath(path,paint);paint.setPathEffect(null);
                double angle=Math.atan2(ey-cy,ex-cx);float arrow=dp(7);Path tip=new Path();tip.moveTo(ex,ey);tip.lineTo(ex-arrow*(float)Math.cos(angle-.5),ey-arrow*(float)Math.sin(angle-.5));tip.lineTo(ex-arrow*(float)Math.cos(angle+.5),ey-arrow*(float)Math.sin(angle+.5));tip.close();paint.setStyle(Paint.Style.FILL);canvas.drawPath(tip,paint);
            }
            // Labels are not shrunk with the scene. Crowded labels are omitted, never their inspector facts.
            List<android.graphics.RectF> occupied=new ArrayList<>();
            for(Node n:projection.nodes()){PointF p=screen(n.id());occupied.add(new android.graphics.RectF(p.x-radius-3,p.y-radius-3,p.x+radius+3,p.y+radius+3));}
            for(int i=0;i<projection.nodes().size();i++){
                Node n=projection.nodes().get(i);PointF p=screen(n.id());if(p.x<-100||p.x>getWidth()+100||p.y<-100||p.y>getHeight()+100)continue;
                paint.setStyle(Paint.Style.FILL);paint.setColor(n.rttMs()==null?0xff536478:n.rttMs()<=20?0xff49d9b2:n.rttMs()<=100?0xfff1c565:0xffff876e);canvas.drawCircle(p.x,p.y,radius,paint);
                paint.setStyle(Paint.Style.STROKE);paint.setStrokeWidth(dp(i==selectedNode?3:2));paint.setColor(i==selectedNode?Color.WHITE:routeColor(n.route()));canvas.drawCircle(p.x,p.y,radius+dp(3),paint);paint.setStyle(Paint.Style.FILL);
                paint.setTextAlign(Paint.Align.CENTER);paint.setTextSize(dp(10));paint.setColor(Color.WHITE);canvas.drawText(n.unknown()?"?":String.valueOf(n.ttlMin()),p.x,p.y+dp(3),paint);
                String label=nodeLabel(n);if(label.length()>22)label=label.substring(0,21)+"…";
                paint.setTextSize(dp(11));float width=paint.measureText(label)+dp(8);float y=p.y+radius+dp(18);
                android.graphics.RectF box=new android.graphics.RectF(p.x-width/2,y-dp(12),p.x+width/2,y+dp(17));boolean collision=false;
                for(android.graphics.RectF other:occupied)if(android.graphics.RectF.intersects(box,other)){collision=true;break;}
                if(!collision&&box.left>=0&&box.right<=getWidth()&&box.bottom<=getHeight()){occupied.add(box);canvas.drawText(label,p.x,y,paint);paint.setColor(0xffa7bacd);String latency=n.rttMs()==null?"—":String.format(Locale.ROOT,n.aggregateRtt()?"~%.1f ms":"%.1f ms",n.rttMs());canvas.drawText(latency,p.x,y+dp(14),paint);}
            }
        }
        private int hit(float x,float y){int best=-1;float distance=dp(30);for(int i=0;i<projection.nodes().size();i++){PointF p=screen(projection.nodes().get(i).id());float d=(float)Math.hypot(x-p.x,y-p.y);if(d<distance){distance=d;best=i;}}return best;}
        @Override public boolean onTouchEvent(MotionEvent event){
            if(!active()){gesture=false;dragging=null;return false;}
            float x=event.getX(),y=event.getY();if(!Float.isFinite(x)||!Float.isFinite(y))return false;
            switch(event.getActionMasked()){
                case MotionEvent.ACTION_DOWN -> {gesture=true;lastX=x;lastY=y;int hit=hit(x,y);dragging=hit<0?null:projection.nodes().get(hit).id();if(hit>=0)select(hit,true);requestFocus();getParent().requestDisallowInterceptTouchEvent(true);return true;}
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
