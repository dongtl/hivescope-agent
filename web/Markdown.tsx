import {memo,useId} from 'react';
import ReactMarkdown, {type Components} from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type {Root,RootContent} from 'hast';
import {tr,useLocale} from './i18n';
import './markdown.css';

const components:Components={
    a:({node: _node,href,children,...props})=>href
        ? <a {...props} href={href} target={href.startsWith('#')?undefined:'_blank'} rel={href.startsWith('#')?undefined:'noopener noreferrer'}>{children}</a>
        : <span className="hm-unlinked">{children}</span>,
    table:({node: _node,...props})=><div className="hm-table-scroll" tabIndex={0}><table {...props}/></div>,
    img:({node: _node,...props})=><img {...props} loading="lazy" referrerPolicy="no-referrer"/>,
};

// GFM scopes note links with clobberPrefix but its shared label ID needs the same isolation.
function scopeFootnoteLabel({labelId}:{labelId:string}){
    return (tree:Root)=>{
        const visit=(node:Root|RootContent):void=>{
            if(node.type==='element'){
                const props=node.properties;
                if(props.id==='footnote-label')props.id=labelId;
                if(Array.isArray(props.ariaDescribedBy))
                    props.ariaDescribedBy=props.ariaDescribedBy.map(id=>id==='footnote-label'?labelId:id);
                else if(props.ariaDescribedBy==='footnote-label')props.ariaDescribedBy=[labelId];
            }
            if('children' in node)node.children.forEach(visit);
        };
        visit(tree);
    };
}

/** Display model prose as Markdown; keep stored messages and user input unchanged. */
export const Markdown=memo(function Markdown({text,className=''}:{text:string;className?:string}){
    useLocale();
    const prefix='hm-'+useId().replace(/[^a-zA-Z0-9_-]/g,'')+'-';
    return <div className={'hm-markdown '+className}><ReactMarkdown
        remarkPlugins={[remarkGfm]}
        remarkRehypeOptions={{
            clobberPrefix:prefix,
            footnoteLabel:tr('Footnotes'),
            footnoteBackLabel:index=>tr('Back to reference {0}',[index+1]),
        }}
        rehypePlugins={[[scopeFootnoteLabel,{labelId:prefix+'footnote-label'}]]}
        components={components}
    >{text}</ReactMarkdown></div>;
});
